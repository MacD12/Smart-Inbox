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

/**
 * Answer one message: alone when that is allowed, else with Claude (and compare the two). Same input and result as analyzeMessage.
 * unseen: there is a photo or voice note the AI cannot see. complained: the customer was unhappy earlier in this chat.
 * The checklist of mayAnswer() is kept in call.trace.own, whoever answers.
 */
export async function answerMessage(input, { unseen = false, complained = false, loadRow = readRow } = {}) {
  const { settings } = input;
  const mode = isDemoAI() ? 'off' : settings.localAnswering ?? 'shadow';
  if (mode === 'off') return analyzeMessage(input);

  const started = performance.now();
  const local = think(input);
  const own = local && await judge({ ...input, local, unseen, complained }, loadRow);
  if (own?.canAnswer) {
    const { source, ...answer } = local;
    const model = 'local-rules';
    return { ...answer, model, reason: `Answered locally: ${whyLocal(own.checks)}.`, call: { route: 'local', model, ok: true, latencyMs: Math.round(performance.now() - started), ...readUsage(null), trace: { own } } };
  }
  const analysis = await analyzeMessage(input);
  analysis.call.trace = { ...analysis.call.trace, own };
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

/** What the local brain saw and whether it may answer alone: ids and numbers only. null when that could not be worked out. */
async function judge(input, loadRow) {
  const { local, examples: [best] = [] } = input;
  try {
    const checks = mayAnswer({ ...input, row: await loadRow(local.category, local.language) });
    const example = best && { id: best.example._id, score: checks.find((c) => c.check === 'similarity').detail.score };
    return { category: local.category, language: local.language, source: local.source?.kind ?? 'none', canAnswer: allPassed(checks), checks, ...(example && { example }) };
  } catch (err) {
    console.warn(`[ai] The local brain could not check a message: ${err.message}`);
    return null;
  }
}

// ---- Shadow: did the two brains agree? ----

const FROM_SOURCE = 0.3; // word overlap from which a reply counts as built on a text
const builtOn = (score, best) => score >= FROM_SOURCE && score >= best * 0.8; // and no other text is clearly closer
const knowledgeText = (k) => `${k.title}\n${k.content}`;

/**
 * The knowledge items and training examples a reply looks built on, the closest first: [{ kind, id, score }].
 * The same guess as in compareBrains, so it can be empty for a reply in another language than the knowledge base.
 */
export function sourcesOf(reply, { knowledge = [], examples = [] }) {
  const found = [
    ...examples.map(({ example }) => ({ kind: 'example', id: example._id, score: contentSimilarity(example.idealReply, reply) })),
    ...knowledge.map((k) => ({ kind: 'knowledge', id: k._id, score: contentSimilarity(knowledgeText(k), reply) })),
  ].sort((a, b) => b.score - a.score);
  return found.filter((x) => builtOn(x.score, found[0].score)).slice(0, 5);
}

/**
 * A cheap guess, without asking anyone: the same category, and Claude's reply is built on the text the local brain used.
 * That is so when no other example or knowledge item is clearly closer to the reply, and the reply names no price that
 * the text does not have. Without any source, both must have answered without facts. It can miss an agreement (a reply
 * in another language than the knowledge base shares no words with it), which only makes the local brain wait longer.
 */
export function compareBrains({ local, claude, knowledge = [], examples = [] }) {
  const sameCategory = local.category === claude.category;
  const sameSource = isSameSource(local, claude.reply ?? '', [...examples.map(({ example }) => example.idealReply), ...knowledge.map(knowledgeText)]);
  return { category: local.category, language: local.language, source: local.source?.kind ?? 'none', sameCategory, sameSource, agreed: sameCategory && sameSource };
}

function isSameSource(local, reply, texts) {
  if (!local.reply.trim() || !reply.trim()) return !local.reply.trim() && !reply.trim(); // spam: no reply from either
  const best = Math.max(0, ...texts.map((text) => contentSimilarity(text, reply)));
  if (!local.source) return best < FROM_SOURCE;
  const own = contentSimilarity(local.source.text, reply);
  const known = amounts(local.source.text);
  return builtOn(own, best) && [...amounts(reply)].every((x) => known.has(x));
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

/** One row of the readiness table, or undefined when there are no samples yet. */
async function readRow(category, language) {
  const [row] = computeReadiness({ calls: await shadowCalls({ 'shadow.category': category, 'shadow.language': language }) });
  return row;
}

// ---- Answering alone ----

/**
 * May the local brain answer this message without Claude? The whole checklist: [{ check, ok, detail }].
 * It may when nothing failed, see allPassed(). ok null = not needed for this message: spam gets no reply, and without
 * any example there is nothing to compare (then "similarity" has failed already).
 * detail: numbers, codes and ids for the dashboard, never text. It is saved with the AI call (services/decision.js).
 * row: the row of the readiness table for this category and language.
 */
export function mayAnswer({ local, text, settings, knowledge = [], examples = [], prices = [], now = new Date(), row, unseen = false, complained = false }) {
  const checks = [];
  const check = (name, ok, detail) => checks.push({ check: name, ok, ...(detail && { detail }) });
  const { category, language } = local;
  const source = local.source?.kind ?? 'none';
  const [best] = examples;
  const spam = category === 'spam';

  check('mode', settings.localAnswering === 'on', { mode: settings.localAnswering ?? 'shadow' });
  check('seen', !unseen);
  check('no_complaint_before', !complained);
  const never = [category, keywordCategory(text)].find((c) => NEVER_LOCAL.includes(c)); // the example can say "faq" while the words say "payment"
  check('category', !never, { category: never ?? category });
  check('language', OFFLINE_LANGUAGES.includes(language), { language });
  check('no_negative_words', !hasNegativeWords(text));
  check('spam', true, { spam });

  const limit = settings.localExampleThreshold ?? 0.8;
  const score = best ? Math.min(best.score, contentSimilarity(text, best.example.customerMessage)) : 0;
  check('source', spam ? null : source === 'example', { source });
  // An example about payments or private matters is always left to a person.
  check('example_type', spam || source !== 'example' ? null : !local.needs_human);
  check('similarity', spam ? null : score >= limit, { score, needed: limit });
  // Things a Claude answer also leaves to a person: a worked-out price, and facts the team has not confirmed.
  check('no_quote', spam ? null : !buildQuote(text, prices, { now }));
  const fact = spam ? null : findKnowledge(text, knowledge);
  check('no_handoff', spam ? null : !fact?.handoff, fact?.handoff ? { knowledge: fact._id } : undefined);
  const compare = !spam && best ? best.example : null;
  // Word overlap does not see that "for 2 nights" is not "for 5 nights", or that "tomorrow" is not "today".
  check('same_details', compare && sameDetails(text, compare.customerMessage));
  // The saved reply goes out as it is: it must be in the customer's language and must not greet somebody else.
  const replyLanguage = compare && detectLanguage(compare.idealReply);
  check('reply_language', compare && replyLanguage === language, compare ? { reply: replyLanguage, needed: language } : undefined);
  check('no_other_person', compare && !namesAPerson(compare.idealReply));

  const key = rowKey(category, language);
  check('row_ready', Boolean(row?.ready), { row: key, samples: row?.samples ?? 0, agreement: row?.agreement ?? null, minSamples: READY.minSamples, minAgreement: READY.minAgreement });
  check('row_ticked', Boolean(settings.localRows?.includes(key)), { row: key });
  return checks;
}

export const allPassed = (checks) => checks.every((c) => c.ok !== false);

/** For a checklist that passed: why, in words, for the reason of the answer: "matches a training example (91% similar)". */
export function whyLocal(checks) {
  const detail = (name) => checks.find((c) => c.check === name).detail;
  if (detail('spam').spam) return 'it looks like spam';
  return `matches a training example (${Math.round(Math.min(detail('similarity').score, 1) * 100)}% similar)`;
}
