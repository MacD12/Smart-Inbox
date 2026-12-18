import { config, isDemoAI } from '../config.js';
import { AiCall, Message, Setting } from '../models/index.js';
import { OFFLINE_LANGUAGES, analyzeMessage, contentSimilarity, detectLanguage, findKnowledge, hasNegativeWords, keywordCategory, offlineAnalyze } from './ai.js';
import { readUsage } from './aiCalls.js';
import { amounts, namesAPerson, sameDetails } from './learning.js';
import { buildQuote } from './quote.js';
import { outcomeOf } from './training.js';

/**
 * The system's own brain, next to Claude (setting localAnswering):
 * shadow  Claude answers. The local brain works out its own answer too, and only whether the two agree is saved.
 * on      the same, and the local brain may answer a message alone when mayAnswer() and the readiness table allow it.
 * off     only Claude.
 *
 * Readiness is counted per category and language AS THE LOCAL BRAIN SEES THEM, because that is all it knows before it
 * answers: of everything it calls "faq" in English, how often was Claude's answer the same?
 */

export const READY = { minSamples: 30, minAgreement: 0.95, days: 90 };
const NEVER_LOCAL = ['complaint', 'payment'];
const canBeLocal = (category, language) => !NEVER_LOCAL.includes(category) && OFFLINE_LANGUAGES.includes(language);
export const rowKey = (category, language) => `${category}:${language}`;

/** Answer one message: alone when that is allowed, else with Claude (and compare the two). Same input and result as analyzeMessage. */
export async function answerMessage(input, { allowLocal = true, isReady = rowIsReady } = {}) {
  const { settings } = input;
  const mode = isDemoAI() ? 'off' : settings.localAnswering ?? 'shadow';
  if (mode === 'off') return analyzeMessage(input);

  const started = performance.now();
  const local = think(input);
  if (local && mode === 'on' && allowLocal) {
    const why = mayAnswer({ ...input, local });
    const key = rowKey(local.category, local.language);
    if (why && settings.localRows?.includes(key) && await isReady(local.category, local.language)) {
      const { source, ...answer } = local;
      const model = 'local-rules';
      return { ...answer, model, reason: `Answered locally: ${why}.`, call: { route: 'local', model, ok: true, latencyMs: Math.round(performance.now() - started), ...readUsage(null) } };
    }
  }
  const analysis = await analyzeMessage(input);
  if (local && ['claude', 'claude_escalated'].includes(analysis.call.route)) {
    analysis.call.shadow = compareBrains({ local, claude: analysis, knowledge: input.knowledge, examples: input.examples });
  }
  return analysis;
}

/** The local brain's own answer, or null: comparing must never stop a customer's message. */
function think({ channel, contact, text, settings, knowledge, examples, prices, businessName = config.businessName, now }) {
  try {
    return offlineAnalyze({ channel, contact, text, knowledge, examples, prices, businessName, defaultLanguage: settings.defaultLanguage || 'en', now });
  } catch (err) {
    console.warn(`[ai] The local brain could not read a message: ${err.message}`);
    return null;
  }
}

// ---- Shadow: did the two brains agree? ----

const FROM_SOURCE = 0.3; // word overlap from which a reply counts as built on a text

/**
 * A cheap guess, without asking anyone: the same category, and Claude's reply is built on the text the local brain used.
 * That is so when no other example or knowledge item is clearly closer to the reply, and the reply names no price that
 * the text does not have. Without any source, both must have answered without facts. It can miss an agreement (a reply
 * in another language than the knowledge base shares no words with it), which only makes the local brain wait longer.
 */
export function compareBrains({ local, claude, knowledge = [], examples = [] }) {
  const sameCategory = local.category === claude.category;
  const sameSource = isSameSource(local, claude.reply ?? '', [...examples.map(({ example }) => example.idealReply), ...knowledge.map((k) => `${k.title}\n${k.content}`)]);
  return { category: local.category, language: local.language, source: local.source?.kind ?? 'none', sameCategory, sameSource, agreed: sameCategory && sameSource };
}

function isSameSource(local, reply, texts) {
  if (!local.reply.trim() || !reply.trim()) return !local.reply.trim() && !reply.trim(); // spam: no reply from either
  const best = Math.max(0, ...texts.map((text) => contentSimilarity(text, reply)));
  if (!local.source) return best < FROM_SOURCE;
  const own = contentSimilarity(local.source.text, reply);
  const known = amounts(local.source.text);
  return own >= FROM_SOURCE && own >= best * 0.8 && [...amounts(reply)].every((x) => known.has(x));
}

// ---- Readiness ----

/**
 * calls: AiCalls with a shadow. replies: the drafts written for those messages ({ ai: { replyTo }, status, sentBy }).
 * Returns one row per category and language, the most messages first.
 */
export function computeReadiness({ calls, replies = [], ticked = [] }) {
  const outcomes = new Map(replies.map((m) => [String(m.ai?.replyTo), outcomeOf(m)]));
  const rows = new Map();
  for (const { shadow, message } of calls) {
    const key = rowKey(shadow.category, shadow.language);
    const row = rows.get(key) ?? { key, category: shadow.category, language: shadow.language, samples: 0, agreed: 0, reviewed: 0, edited: 0 };
    rows.set(key, row);
    row.samples += 1;
    if (shadow.agreed) row.agreed += 1;
    const outcome = outcomes.get(String(message));
    if (['approved', 'edited', 'rejected'].includes(outcome)) row.reviewed += 1;
    if (outcome === 'edited') row.edited += 1;
  }
  return [...rows.values()].map((r) => {
    const agreement = r.agreed / r.samples;
    const never = !canBeLocal(r.category, r.language);
    return {
      ...r, agreement, editedRate: r.reviewed ? r.edited / r.reviewed : null, never,
      ready: !never && r.samples >= READY.minSamples && agreement >= READY.minAgreement, ticked: ticked.includes(r.key),
    };
  }).sort((a, b) => b.samples - a.samples || a.key.localeCompare(b.key));
}

/** Real customer messages of the last 90 days. An agreement from long ago says little about today's knowledge base. */
const shadowCalls = (filter = {}, now = new Date()) => AiCall.find({
  source: 'inbound', 'shadow.category': { $exists: true }, createdAt: { $gte: new Date(now.getTime() - READY.days * 864e5) }, ...filter,
}).select('shadow message').lean();

export async function loadReadiness() {
  const [settings, calls] = await Promise.all([Setting.get(), shadowCalls()]);
  const replies = await Message.find({ 'ai.replyTo': { $in: calls.map((c) => c.message) } }).select('status sentBy ai').lean();
  return { rows: computeReadiness({ calls, replies, ticked: settings.localRows }), ...READY, mode: settings.localAnswering };
}

async function rowIsReady(category, language) {
  const [row] = computeReadiness({ calls: await shadowCalls({ 'shadow.category': category, 'shadow.language': language }) });
  return Boolean(row?.ready);
}

// ---- Answering alone ----

/**
 * May the local brain answer this message without Claude? Returns why ("matches a training example (91% similar)")
 * or null. The readiness of the row is a separate check.
 */
export function mayAnswer({ local, text, contact, settings, knowledge = [], examples = [], prices = [], now = new Date() }) {
  if (!canBeLocal(local.category, local.language) || NEVER_LOCAL.includes(keywordCategory(text)) || hasNegativeWords(text)) return null;
  if (local.category === 'spam') return 'it looks like spam';

  const [best] = examples;
  const limit = settings.localExampleThreshold ?? 0.8;
  if (local.source?.kind !== 'example' || local.needs_human) return null;
  const score = Math.min(best.score, contentSimilarity(text, best.example.customerMessage));
  if (score < limit) return null;
  // Things a Claude answer also leaves to a person: a worked-out price, and facts the team has not confirmed.
  if (buildQuote(text, prices, { now }) || findKnowledge(text, knowledge)?.handoff) return null;
  // Word overlap does not see that "for 2 nights" is not "for 5 nights", or that "tomorrow" is not "today".
  if (!sameDetails(text, best.example.customerMessage)) return null;
  // The saved reply goes out as it is: it must be in the customer's language and must not greet somebody else.
  if (detectLanguage(best.example.idealReply) !== local.language || namesAPerson(best.example.idealReply)) return null;
  return `matches a training example (${Math.round(Math.min(score, 1) * 100)}% similar)`;
}
