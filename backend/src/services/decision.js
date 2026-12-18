import { config } from '../config.js';
import { AiCall, KnowledgeGap, KnowledgeItem, Message, TrainingExample } from '../models/index.js';
import { groupGaps, lessonReply } from './learning.js';
import { sourcesOf } from './localBrain.js';
import { reasonCode } from './training.js';

/**
 * How the agent decided: the steps of one message, saved with its AI call (AiCall.trace) and read back for the dashboard.
 * Only ids, numbers and short codes are saved, never text. The texts are looked up when somebody opens the decision.
 *
 * result of a step:
 * pass     done, the message went on
 * stop     this step could not finish it (the own brain was not allowed, Claude failed, a person must look)
 * exit     the message was finished here (no AI needed, the own brain answered, the budget is used up)
 * skipped  not used for this message; detail.code says why
 * The last step, "outcome", has the decision itself: auto_send | draft | ignore.
 */
export const STAGES = ['received', 'needs_ai', 'combine', 'own_brain', 'budget', 'claude', 'second_model', 'rules', 'outcome'];
const step = (stage, result, detail) => ({ stage, result, ...(detail && { detail }) });
const notReached = (stage) => step(stage, 'skipped', { code: 'not_reached' });

function combineStep({ channel, source, messages, waited }) {
  if (waited) return step('combine', 'pass', { messages: messages.length });
  const code = channel === 'email' ? 'email' : source === 'test' ? 'simulator' : source === 'try' ? 'try' : 'off';
  return step('combine', 'skipped', { code });
}

function ownBrainStep({ route, trace: { own } = {} }) {
  if (own === undefined) return route === 'local' ? step('own_brain', 'exit', { code: 'demo' }) : step('own_brain', 'skipped', { code: 'off' });
  if (!own?.checks) return step('own_brain', 'stop', { code: 'error' });
  const failed = own.checks.filter((c) => c.ok === false).map((c) => c.check);
  return route === 'local' ? step('own_brain', 'exit', { code: 'answered' }) : step('own_brain', 'stop', { code: 'checks', failed });
}

function claudeSteps({ route, model, errorCode, attempts, trace: { second } = {} }) {
  if (route === 'local') return ['budget', 'claude', 'second_model'].map(notReached);
  if (route === 'fallback' && /^budget_/.test(errorCode)) return [step('budget', 'exit', { code: errorCode }), notReached('claude'), notReached('second_model')];

  const straight = second?.why === 'quote' && second.result !== 'paused'; // a quote goes to the second model at once
  const failed = route === 'fallback';
  const { claude } = config;
  return [
    step('budget', 'pass'),
    straight ? step('claude', 'skipped', { code: 'quote' })
      : failed ? step('claude', 'stop', { code: errorCode })
        : step('claude', 'pass', { model: attempts?.[0]?.model ?? model }),
    second ? step('second_model', second.result === 'answered' ? 'pass' : 'stop', { why: second.why, ...(second.result === 'answered' ? { model } : { code: second.code ?? second.result }) })
      : failed ? notReached('second_model')
        : step('second_model', 'skipped', { code: claude.escalateModel && claude.escalateModel !== claude.model ? 'not_needed' : 'not_set_up' }),
  ];
}

function rulesStep({ analysis, decision, settings, unseen }) {
  const numbers = { confidence: analysis.confidence, needed: settings.confidenceThreshold };
  if (decision.action === 'auto_send') return step('rules', 'pass', numbers);
  if (decision.action === 'ignore') return step('rules', 'exit', { code: analysis.category === 'spam' ? 'spam' : 'channel_off' });
  const { code } = reasonCode(decision.reason); // its detail can be Claude's own words, so only the code is kept
  return step('rules', 'stop', { code: code === 'ai' && unseen ? 'unseen' : code, ...(code === 'lowConfidence' && numbers) });
}

/**
 * The record of one message, or undefined when it could not be made: that must never stop a customer's message.
 * messages: everything that was answered together. waited: they came out of the quiet period.
 * skipped: why no AI was needed ('blocked' | 'channel_off' | 'acknowledgement'); then there is no analysis.
 */
export function buildTrace({ channel, source = 'inbound', messages = [], waited = false, skipped, analysis, decision, settings, unseen = false, knowledge = [], examples = [] }) {
  try {
    const ids = messages.map((m) => m._id);
    const received = step('received', 'pass');
    const outcome = step('outcome', decision.action);
    if (skipped) {
      return { messages: ids, steps: [received, step('needs_ai', 'exit', { code: skipped }), ...STAGES.slice(2, -1).map(notReached), outcome] };
    }
    const { call } = analysis;
    return {
      messages: ids,
      steps: [
        received,
        source === 'try' ? step('needs_ai', 'skipped', { code: 'try' }) : step('needs_ai', 'pass'),
        combineStep({ channel, source, messages, waited }),
        ownBrainStep(call), ...claudeSteps(call),
        rulesStep({ analysis, decision, settings, unseen }), outcome,
      ],
      own: call.trace?.own ?? undefined,
      used: ['claude', 'claude_escalated'].includes(call.route) ? sourcesOf(analysis.reply, { knowledge, examples }) : undefined,
    };
  } catch (err) {
    console.warn(`[ai] The decision could not be recorded: ${err.message}`);
    return undefined;
  }
}

// ---- Reading it back ----

/** One AI call with the titles of the facts and lessons it names. title null = deleted since then. */
export async function explainCall(call) {
  const { own, used = [], steps = [] } = call.trace ?? {};
  const facts = [...used.filter((u) => u.kind === 'knowledge').map((u) => u.id), ...(own?.checks ?? []).map((c) => c.detail?.knowledge).filter(Boolean)];
  const lessons = [...used.filter((u) => u.kind === 'example').map((u) => u.id), own?.example?.id].filter(Boolean);
  const [items, examples] = await Promise.all([
    facts.length ? KnowledgeItem.find({ _id: { $in: facts } }).select('title').lean() : [],
    lessons.length ? TrainingExample.find({ _id: { $in: lessons } }).select('customerMessage').lean() : [],
  ]);
  const titles = new Map([...items.map((k) => [String(k._id), k.title]), ...examples.map((e) => [String(e._id), e.customerMessage])]);
  const title = (id) => titles.get(String(id)) ?? null;
  // Claude answered, but no fact was found: the guess compares words, so it rarely works in another language.
  const missing = steps.length > 0 && ['claude', 'claude_escalated'].includes(call.route) && !used.length;
  return {
    tracked: steps.length > 0, // false: the message was answered before decisions were recorded
    call: {
      route: call.route, model: call.model, category: call.category, language: call.language, confidence: call.confidence,
      costUsd: call.costUsd, latencyMs: call.latencyMs, decision: call.decision, errorCode: call.errorCode, source: call.source, at: call.createdAt,
    },
    steps,
    own: own ? {
      ...own,
      example: own.example && { ...own.example, title: title(own.example.id) },
      checks: own.checks?.map((c) => (c.detail?.knowledge ? { ...c, detail: { ...c.detail, title: title(c.detail.knowledge) } } : c)),
    } : null,
    used: used.map((u) => ({ ...u, title: title(u.id) })),
    usedMissing: missing ? (call.language === 'en' ? 'no_match' : 'language') : null,
    shadow: call.shadow ?? null,
  };
}

/** The question Claude had no fact for, with every open record of the same question: one new fact closes them all. */
async function openGap(ids) {
  const gap = await KnowledgeGap.findOne({ message: { $in: ids }, status: 'open' }).lean();
  if (!gap) return null;
  const all = await KnowledgeGap.find({ status: 'open' }).sort({ createdAt: -1 }).lean();
  const { count, ids: same } = groupGaps(all).find((g) => g.ids.some((id) => id.equals(gap._id)));
  return { question: gap.question, count, ids: same };
}

/** What "Save as lesson" starts with: the reply the customer got, or will get. A person checks it before it is saved. */
async function lessonOf({ last, reply, name }) {
  let text = reply?.body;
  if (!reply || reply.status === 'rejected') {
    // The agent's reply was not used. Did a person answer before the customer wrote again?
    const next = await Message.findOne({
      conversation: last.conversation, createdAt: { $gt: last.createdAt },
      $or: [{ direction: 'inbound' }, { direction: 'outbound', status: 'sent', sentBy: 'human' }],
    }).sort({ createdAt: 1 }).lean();
    text = next?.direction === 'outbound' ? next.body : '';
  }
  const source = reply?.status === 'rejected' ? 'rejected' : reply?.status !== 'sent' ? 'manual' : reply.ai?.originalDraft ? 'edited' : 'approved';
  return { ...lessonReply(text, name), source, messageId: reply && reply.status !== 'draft' ? reply._id : null };
}

/** The decision about a message, by the id of the customer's message or of our reply to it. null = no such message. */
export async function loadDecision(messageId) {
  let message = await Message.findById(messageId).lean();
  if (message?.direction === 'outbound') message = message.ai?.replyTo ? await Message.findById(message.ai.replyTo).lean() : null;
  if (!message) return null;

  const call = await AiCall.findOne({ $or: [{ message: message._id }, { 'trace.messages': message._id }] }).sort({ createdAt: -1 }).lean();
  const ids = call?.trace?.messages?.length ? call.trace.messages : [message._id];
  const [messages, reply, { conversation }] = await Promise.all([
    ids.length > 1 ? Message.find({ _id: { $in: ids } }).sort({ createdAt: 1, _id: 1 }).lean() : [message],
    // Messages that were answered together: the reply belongs to the last one.
    Message.findOne({ direction: 'outbound', 'ai.replyTo': call?.message ?? message._id }).sort({ createdAt: -1 }).lean(),
    Message.findById(message._id).select('conversation').populate({ path: 'conversation', select: 'channel contact', populate: { path: 'contact', select: 'name email phone' } }).lean(),
  ]);
  const contact = conversation?.contact;
  const [gap, lesson] = await Promise.all([openGap(ids), lessonOf({ last: messages.at(-1), reply, name: contact?.name })]);
  return {
    message: {
      id: message._id, conversationId: message.conversation, text: messages.map((m) => m.body).join('\n'), count: messages.length, at: message.createdAt,
      channel: conversation?.channel, from: contact?.name || contact?.email || contact?.phone || null, waiting: Boolean(message.pendingUntil),
    },
    reply: reply && { id: reply._id, text: reply.body, status: reply.status, sentBy: reply.sentBy, edited: Boolean(reply.ai?.originalDraft), draft: reply.ai?.originalDraft || reply.body, at: reply.createdAt },
    gap, lesson,
    ...(call ? await explainCall(call) : { tracked: false, call: null, steps: [], own: null, used: [], usedMissing: null, shadow: null }),
  };
}
