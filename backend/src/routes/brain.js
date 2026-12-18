import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import mongoose from 'mongoose';
import { z } from 'zod';
import { AuditLog, Conversation, Idea, IDEA_STATUSES, KnowledgeItem, Message, Setting, TrainingExample } from '../models/index.js';
import { asyncHandler } from '../middleware/auth.js';
import { config, isDemoAI, modelNames } from '../config.js';
import { claudeState } from '../services/ai.js';
import { compareAccepted, computeBrain } from '../services/brain.js';
import { recordAiCall } from '../services/aiCalls.js';
import { aiLimits } from '../services/budget.js';
import { askForIdeas } from '../services/ideas.js';
import { expandPrices, getPriceItems } from '../services/priceSync.js';
import { computePerformance, outcomeOf } from '../services/training.js';

/** AI brain page: what the agent knows, how it grows, and ideas to improve it. */
const r = Router();
const periodOf = (value) => ([7, 30, 90].includes(Number(value)) ? Number(value) : 30);

async function loadBrain(days, now = new Date()) {
  const since = new Date(now.getTime() - days * 864e5);
  const before = new Date(since.getTime() - days * 864e5);
  const [settings, rawKnowledge, rawExamples, messages, inboundCount, prices] = await Promise.all([
    Setting.get(),
    KnowledgeItem.find().select('title content section active handoff createdAt').lean(),
    TrainingExample.find().lean(),
    Message.find({ direction: 'outbound', createdAt: { $gte: before } }).select('conversation body status sentBy ai learnStatus createdAt').lean(),
    Message.countDocuments({ direction: 'inbound', createdAt: { $gte: since } }),
    getPriceItems(),
  ]);
  // Show prices, not price codes such as {{price:id}}.
  const knowledge = rawKnowledge.map((k) => ({ ...k, content: expandPrices(k.content, prices) }));
  const examples = rawExamples.map((e) => ({ ...e, idealReply: expandPrices(e.idealReply, prices) }));
  const convos = await Conversation.find({ _id: { $in: [...new Set(messages.map((m) => String(m.conversation)))] } })
    .select('channel category contact').populate('contact', 'language').lean();
  const convoInfo = new Map(convos.map((c) => [String(c._id), { channel: c.channel, category: c.category, language: c.contact?.language }]));
  const timeZone = settings.businessHours?.timezone || 'UTC';
  const current = messages.filter((m) => m.createdAt >= since);
  const shared = {
    convoInfo, days, timeZone, settings: settings.toObject(), demoAI: isDemoAI(), examples,
    knowledgeCount: knowledge.filter((k) => k.active !== false).length,
  };
  return {
    settings,
    messages: current,
    brain: computeBrain({ knowledge, examples, days, now, timeZone }),
    performance: computePerformance({ ...shared, now, messages: current, inboundCount }),
    previous: computePerformance({ ...shared, now: since, messages: messages.filter((m) => m.createdAt < since) }),
  };
}

r.get('/', asyncHandler(async (req, res) => {
  const { brain, performance, previous } = await loadBrain(periodOf(req.query.days));
  const before = new Map(previous.byCategory.map((c) => [c.key, c]));
  res.json({
    ...brain,
    businessName: config.businessName,
    ai: { demo: isDemoAI(), model: modelNames(), lastError: claudeState.lastError },
    accepted: compareAccepted(performance.totals, previous.totals),
    skills: performance.byCategory.filter((c) => c.reviewed > 0).map((c) => ({ key: c.key, ...compareAccepted(c, before.get(c.key)) })),
    toReview: performance.training.toReview,
    openIdeas: await Idea.countDocuments({ status: { $ne: 'done' } }),
  });
}));

// ---- Ideas ----

r.get('/ideas', asyncHandler(async (_req, res) => res.json(await Idea.find().sort({ createdAt: -1 }).limit(200).lean())));

/** Replies a person changed or threw away, newest first, with the customer's message: where the agent was wrong. */
async function reviewedReplies(messages, limit = 12) {
  const list = messages.filter((m) => ['edited', 'rejected'].includes(outcomeOf(m))).sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);
  return Promise.all(list.map(async (m) => {
    const customer = await Message.findOne({ conversation: m.conversation, direction: 'inbound', createdAt: { $lte: m.createdAt } }).sort({ createdAt: -1 }).select('body').lean();
    const outcome = outcomeOf(m);
    return { outcome, customer: customer?.body, draft: m.ai?.originalDraft || m.body, final: outcome === 'edited' ? m.body : '' };
  }));
}

const ideaText = z.string().trim().max(2000);

/** Save the team's own idea as it is (no Claude, no cost). */
r.post('/ideas', asyncHandler(async (req, res) => {
  const { idea } = z.object({ idea: ideaText.min(3) }).parse(req.body);
  const title = idea.length > 120 ? `${idea.slice(0, 119).trimEnd()}…` : idea;
  res.status(201).json([await Idea.create({ title, why: title === idea ? '' : idea, original: idea, origin: 'team' })]);
}));

/** Claude improves the team's idea, or (without one) suggests new ideas. Each call costs a little Claude credit. */
const askBody = z.object({
  idea: ideaText.default(''),
  language: z.string().regex(/^[a-z]{2,3}$/).default('en'),
  days: z.number().optional(),
});
r.post('/ideas/ask', rateLimit({ windowMs: 60_000, limit: 6 }), asyncHandler(async (req, res) => {
  const { idea, language, days } = askBody.parse(req.body);
  if (isDemoAI()) return res.status(409).json({ error: 'Add a Claude API key first (see Connections).' });
  const [{ brain, performance, settings, messages }, existing] = await Promise.all([
    loadBrain(periodOf(days)),
    Idea.find().sort({ createdAt: -1 }).limit(40).select('title').lean(),
  ]);
  let ideas;
  try {
    const reviews = await reviewedReplies(messages);
    ideas = await askForIdeas({ idea, language, brain, performance, settings, reviews, existing: existing.map((x) => x.title) }, { onCall: (call) => recordAiCall({ ...call, source: 'ideas' }), limits: aiLimits });
  } catch (err) {
    console.warn(`[brain] ${err.message}`);
    return res.status(err.blocked ? 409 : 502).json({ error: err.message });
  }
  const saved = [];
  for (const x of ideas) saved.push(await Idea.create({ ...x, origin: idea ? 'team' : 'claude', original: idea }));
  if (saved.length) await AuditLog.create({ action: 'brain.ideas_added', actor: 'admin', details: { n: saved.length } });
  res.status(201).json(saved);
}));

r.param('id', (_req, res, next, id) => (mongoose.isValidObjectId(id) ? next() : res.status(400).json({ error: 'Invalid id' })));

r.patch('/ideas/:id', asyncHandler(async (req, res) => {
  const { status } = z.object({ status: z.enum(IDEA_STATUSES) }).parse(req.body);
  const idea = await Idea.findByIdAndUpdate(req.params.id, { status, doneAt: status === 'done' ? new Date() : null }, { returnDocument: 'after' });
  if (!idea) return res.status(404).json({ error: 'Not found' });
  res.json(idea);
}));

r.delete('/ideas/:id', asyncHandler(async (req, res) => {
  await Idea.findByIdAndDelete(req.params.id);
  res.status(204).end();
}));

export default r;
