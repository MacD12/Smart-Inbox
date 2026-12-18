import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { AiCall, Conversation, Message, KnowledgeGap, KnowledgeItem, Setting, TrainingExample, AuditLog, CATEGORIES } from '../models/index.js';
import { asyncHandler } from '../middleware/auth.js';
import { isDemoAI } from '../config.js';
import { answerMessage, loadReadiness } from '../services/localBrain.js';
import { exampleFlags, groupGaps, lessonReply, loadSuggestions } from '../services/learning.js';
import { recordAiCall } from '../services/aiCalls.js';
import { aiLimits, aiStatus } from '../services/budget.js';
import { computeCache } from '../services/cacheStats.js';
import { buildTrace, explainCall, loadDecision } from '../services/decision.js';
import { decide } from '../services/rules.js';
import { computePerformance, pickExamples } from '../services/training.js';
import { computeWorkload } from '../services/workload.js';
import { expandPrices, getPriceItems, loadAgentKnowledge, priceTokenError } from '../services/priceSync.js';

/** Agent page: performance tracking, the "Improve" review queue, training examples and a dry-run tester. */
const r = Router();

const daysOf = (req) => ([7, 30, 90].includes(Number(req.query.days)) ? Number(req.query.days) : 30);

// ---- May Claude be asked now? The banner on every page ----

r.get('/status', asyncHandler(async (_req, res) => res.json(await aiStatus())));

// ---- Performance ----

r.get('/performance', asyncHandler(async (req, res) => {
  const days = daysOf(req);
  const now = new Date();
  const since = new Date(now.getTime() - days * 864e5);
  const [settings, messages, inboundCount, knowledgeCount, examples] = await Promise.all([
    Setting.get(),
    Message.find({ direction: 'outbound', createdAt: { $gte: since } }).select('conversation status sentBy ai learnStatus createdAt').lean(),
    Message.countDocuments({ direction: 'inbound', createdAt: { $gte: since } }),
    KnowledgeItem.countDocuments({ active: true }),
    TrainingExample.find().select('active uses').lean(),
  ]);
  const ids = [...new Set(messages.map((m) => String(m.conversation)))];
  const convos = await Conversation.find({ _id: { $in: ids } }).select('channel category contact').populate('contact', 'language').lean();
  const convoInfo = new Map(convos.map((c) => [String(c._id), { channel: c.channel, category: c.category, language: c.contact?.language }]));
  res.json(computePerformance({
    messages, convoInfo, inboundCount, days, now,
    timeZone: settings.businessHours?.timezone || 'UTC',
    settings: settings.toObject(), demoAI: isDemoAI(), knowledgeCount, examples,
  }));
}));

// ---- Workload: who answered the messages, and what did it cost? ----

r.get('/workload', asyncHandler(async (req, res) => {
  const days = daysOf(req);
  const now = new Date();
  const [settings, status, calls] = await Promise.all([
    Setting.get(),
    aiStatus(now),
    AiCall.find({ createdAt: { $gte: new Date(now.getTime() - days * 864e5) } }).select('route source decision costUsd createdAt').lean(),
  ]);
  res.json({ ...computeWorkload({ calls, days, now, timeZone: settings.businessHours?.timezone || 'UTC' }), periods: status.periods });
}));

// ---- Prompt cache: how much was read from it, and does it pay for itself? ----

r.get('/cache', asyncHandler(async (req, res) => {
  const days = daysOf(req);
  const now = new Date();
  const [settings, calls] = await Promise.all([
    Setting.get(),
    // The ideas have their own prompt, so they never share this cache.
    AiCall.find({ createdAt: { $gte: new Date(now.getTime() - days * 864e5) }, source: { $ne: 'ideas' } })
      .select('model inputTokens outputTokens cacheReadTokens cacheWriteTokens costUsd attempts createdAt').lean(),
  ]);
  res.json(computeCache({ calls, settings, days, now, timeZone: settings.businessHours?.timezone || 'UTC' }));
}));

// ---- The system's own brain: how often does it agree with Claude? ----

r.get('/readiness', asyncHandler(async (_req, res) => res.json({ ...(await loadReadiness()), claude: !isDemoAI() })));

// ---- How the agent decided about one message ----

r.get('/decision/:messageId', asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.messageId)) return res.status(400).json({ error: 'Bad id' });
  const found = await loadDecision(req.params.messageId);
  if (!found) return res.status(404).json({ error: 'Not found' });
  res.json(found);
}));

// ---- Improve: drafts a person changed, threw away, or the AI was unsure about ----

const REVIEW_FILTERS = {
  edited: { sentBy: 'human', 'ai.originalDraft': { $exists: true, $nin: [null, ''] } },
  rejected: { status: 'rejected', sentBy: 'ai_approved' },
  lowconf: { sentBy: { $in: ['ai_approved', 'ai_auto'] }, status: { $ne: 'draft' }, 'ai.confidence': { $lt: 0.6 }, 'ai.reason': { $not: /away message/i } },
};
const notDone = { learnStatus: { $exists: false } };

r.get('/review', asyncHandler(async (req, res) => {
  const type = REVIEW_FILTERS[req.query.type] ? req.query.type : 'edited';
  const counts = Object.fromEntries(await Promise.all(Object.entries(REVIEW_FILTERS).map(
    async ([k, f]) => [k, await Message.countDocuments({ direction: 'outbound', ...f, ...notDone })],
  )));
  const [suggested, gaps] = await Promise.all([loadSuggestions(), openGaps()]);
  Object.assign(counts, { suggested: suggested.length, gaps: gaps.length });
  const items = await Message.find({ direction: 'outbound', ...REVIEW_FILTERS[type], ...notDone }).sort({ createdAt: -1 }).limit(30).lean();
  const convos = new Map((await Conversation.find({ _id: { $in: items.map((m) => m.conversation) } }).populate('contact').lean()).map((c) => [String(c._id), c]));

  const out = await Promise.all(items.map(async (m) => {
    const [customer, followUp] = await Promise.all([
      Message.findOne({ conversation: m.conversation, direction: 'inbound', createdAt: { $lte: m.createdAt } }).sort({ createdAt: -1 }).lean(),
      m.status === 'sent' ? null : Message.findOne({ conversation: m.conversation, direction: 'outbound', status: 'sent', sentBy: 'human', createdAt: { $gte: m.createdAt } }).sort({ createdAt: 1 }).lean(),
    ]);
    const c = convos.get(String(m.conversation));
    return {
      messageId: m._id,
      conversationId: m.conversation,
      channel: c?.channel,
      category: c?.category,
      language: c?.contact?.language,
      contact: c?.contact ? { name: c.contact.name, email: c.contact.email, phone: c.contact.phone } : null,
      customerMessage: customer?.body || '',
      aiDraft: m.ai?.originalDraft || m.body,
      finalReply: type === 'edited' ? m.body : (m.status === 'sent' ? m.body : followUp?.body || ''),
      confidence: m.ai?.confidence ?? null,
      reason: m.ai?.reason || '',
      createdAt: m.createdAt,
    };
  }));
  res.json({ type, counts, items: out });
}));

// Drafts from Claude that were sent without a change: the best material for new training examples.
r.get('/suggested', asyncHandler(async (_req, res) => res.json(await loadSuggestions())));

// Questions the knowledge base could not answer, the same question once with a count.
const openGaps = async () => groupGaps(await KnowledgeGap.find({ status: 'open' }).sort({ createdAt: -1 }).limit(1000).lean());
r.get('/gaps', asyncHandler(async (_req, res) => res.json(await openGaps())));

const idList = z.array(z.string().refine((x) => mongoose.isValidObjectId(x), 'Bad id')).max(1000);
const closeBody = z.object({ ids: idList.min(1), status: z.enum(['added', 'dismissed']) });
r.post('/gaps/close', asyncHandler(async (req, res) => {
  const { ids, status } = closeBody.parse(req.body);
  const { modifiedCount } = await KnowledgeGap.updateMany({ _id: { $in: ids }, status: 'open' }, { status });
  res.json({ closed: modifiedCount });
}));

const markBody = z.object({ status: z.enum(['learned', 'dismissed']) });
r.post('/review/:messageId', asyncHandler(async (req, res) => {
  if (!mongoose.isValidObjectId(req.params.messageId)) return res.status(400).json({ error: 'Bad id' });
  const { status } = markBody.parse(req.body);
  const msg = await Message.findOneAndUpdate({ _id: req.params.messageId, direction: 'outbound' }, { learnStatus: status }, { returnDocument: 'after' });
  if (!msg) return res.status(404).json({ error: 'Not found' });
  res.json({ ok: true });
}));

// ---- Training examples ----

const exampleBody = z.object({
  customerMessage: z.string().trim().min(2).max(5000),
  idealReply: z.string().trim().min(2).max(5000),
  category: z.enum([...CATEGORIES, '']).default(''),
  language: z.string().max(20).default(''),
  channel: z.enum(['any', 'email', 'whatsapp']).default('any'),
  active: z.boolean().default(true),
  source: z.enum(['manual', 'edited', 'rejected', 'lowconf', 'approved']).default('manual'),
  messageId: z.string().optional(),
  messageIds: idList.default([]), // every draft with the same question: one example answers them all
});

r.get('/examples', asyncHandler(async (_req, res) => {
  const [examples, prices] = await Promise.all([TrainingExample.find().sort({ createdAt: -1 }).lean(), getPriceItems()]);
  const flags = exampleFlags(examples, prices);
  res.json(examples.map((e) => ({ ...e, preview: e.idealReply.includes('{{') ? expandPrices(e.idealReply, prices) : null, flags: flags.get(String(e._id)) ?? {} })));
}));

r.post('/examples', asyncHandler(async (req, res) => {
  const { messageId, messageIds, ...data } = exampleBody.parse(req.body);
  const tokenError = await priceTokenError(data.idealReply);
  if (tokenError) return res.status(400).json({ error: tokenError });
  const validMsg = messageId && mongoose.isValidObjectId(messageId) ? messageId : messageIds[0];
  const example = await TrainingExample.create({ ...data, message: validMsg });
  if (validMsg) await Message.updateMany({ _id: { $in: [validMsg, ...messageIds] }, direction: 'outbound' }, { learnStatus: 'learned' });
  await AuditLog.create({ action: 'training.example_added', actor: 'admin', details: { exampleId: example._id, source: data.source } });
  res.status(201).json(example);
}));

r.patch('/examples/:id', asyncHandler(async (req, res) => {
  const update = exampleBody.omit({ messageId: true, messageIds: true, source: true }).partial().parse(req.body);
  const tokenError = await priceTokenError(update.idealReply);
  if (tokenError) return res.status(400).json({ error: tokenError });
  const example = await TrainingExample.findByIdAndUpdate(req.params.id, update, { returnDocument: 'after', runValidators: true });
  if (!example) return res.status(404).json({ error: 'Not found' });
  res.json(example);
}));

r.delete('/examples/:id', asyncHandler(async (req, res) => {
  await TrainingExample.findByIdAndDelete(req.params.id);
  res.status(204).end();
}));

// ---- Try: run the agent on a message without saving or sending anything ----

const tryBody = z.object({ text: z.string().trim().min(1).max(5000), channel: z.enum(['email', 'whatsapp']).default('whatsapp') });
r.post('/try', asyncHandler(async (req, res) => {
  const { text, channel } = tryBody.parse(req.body);
  const [settings, { knowledge, examples: allExamples, prices }] = await Promise.all([Setting.get(), loadAgentKnowledge()]);
  const examples = pickExamples(text, allExamples, { channel });
  const analysis = await answerMessage({ channel, contact: {}, history: [], text, settings, knowledge, examples, prices, limits: aiLimits });
  const decision = decide({ analysis, settings, channel, contact: {}, recentAutoReplies: 0 });
  const call = {
    ...analysis.call, channel, source: 'try',
    category: analysis.category, language: analysis.language, confidence: analysis.confidence, decision: decision.action,
    trace: buildTrace({ channel, source: 'try', analysis, decision, settings, knowledge, examples }),
  };
  await recordAiCall(call);
  res.json({
    analysis,
    decision,
    // Nothing is saved under a message id here, so the decision comes with the answer.
    how: {
      ...(await explainCall(call)),
      lesson: { ...lessonReply(analysis.reply), source: 'manual', messageId: null },
      gap: analysis.knowledge_gap && analysis.gap_question ? { question: analysis.gap_question, count: 1, ids: [] } : null,
    },
    examples: examples.map(({ example, score }) => ({ id: example._id, customerMessage: example.customerMessage, score: Math.round(Math.min(score, 1) * 100) / 100 })),
  });
}));

export default r;
