import { config } from '../config.js';
import { Conversation, KnowledgeGap, Message, TrainingExample } from '../models/index.js';
import { contentSimilarity, detectLanguage } from './ai.js';
import { formatPrice } from './priceSync.js';
import { similarity } from './training.js';

/** What the agent can learn from its own work: suggested examples, missing knowledge, and examples that need a look. */

const DAY = 864e5;
const alike = (a, b) => contentSimilarity(a, b) || similarity(a, b); // very short texts have no "content" words

/** Put items that ask about the same thing together. The first item of a group decides. */
export function groupSimilar(items, textOf, { min = 0.7, same = () => true } = {}) {
  const groups = [];
  for (const item of items) {
    const group = groups.find(([first]) => same(first, item) && alike(textOf(first), textOf(item)) >= min);
    if (group) group.push(item); else groups.push([item]);
  }
  return groups;
}

// ---- Prices and other details in a text ----

const CURRENCY = { $: 'usd', us$: 'usd', usd: 'usd', dollars: 'usd', '€': 'eur', eur: 'eur', '£': 'gbp', gbp: 'gbp', rs: 'lkr', 'rs.': 'lkr', lkr: 'lkr', රු: 'lkr', 'රු.': 'lkr' };
const MONEY = /(us\$|[$€£]|\b(?:usd|eur|gbp|lkr|rs\.?)|රු\.?)\s*(\d(?:[\d.,]*\d)?)|(\d(?:[\d.,]*\d)?)\s*(usd|eur|gbp|lkr|dollars|[$€£])/gi;
/** "1,200.50", "1200" and the German "1.200,50": a point or comma before exactly three digits only groups them. */
const number = (s) => Number(s.replace(/[.,](?=\d{3}(?!\d))/g, '').replace(',', '.'));
function readMoney(text) {
  return [...String(text).matchAll(MONEY)].map((m) => ({
    currency: CURRENCY[(m[1] || m[4]).toLowerCase()], value: number(m[2] || m[3]), text: m[0].trim(), after: text.slice(m.index + m[0].length, m.index + m[0].length + 20),
  }));
}
/** Every price in a text, as comparable values ("$1,200" and "1200 USD" are the same). */
export const amounts = (text) => new Set(readMoney(text).map((m) => `${m.currency}${m.value}`));

const DETAILS = new RegExp(`(?<![\\p{L}\\p{N}_])(${[
  'today', 'tonight', 'tomorrow', 'yesterday', 'now', 'weekend', 'morning', 'afternoon', 'evening', 'night',
  'mondays?', 'tuesdays?', 'wednesdays?', 'thursdays?', 'fridays?', 'saturdays?', 'sundays?',
  'january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december',
  'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'not', 'no', 'without', "\\w+n't", 'ada', 'heta', 'dan',
  'heute', 'morgen', 'übermorgen', 'gestern', 'jetzt', 'wochenende', 'vormittags?', 'nachmittags?', 'abends?', 'nachts?', 'montags?', 'dienstags?', 'mittwochs?', 'donnerstags?', 'freitags?', 'samstags?', 'sonntags?',
  'januar', 'februar', 'märz', 'mai', 'juni', 'juli', 'oktober', 'dezember', 'zwei', 'drei', 'vier', 'fünf', 'sechs', 'sieben', 'acht', 'neun', 'zehn', 'nicht', 'nie', 'kein\\w*', 'ohne',
].join('|')})(?![\\p{L}\\p{N}_])|\\d+|අද|හෙට|ඊයේ|දැන්|இன்று|நாளை|நேற்று|இப்போது`, 'gu');
const detailsOf = (text) => [...new Set(String(text).toLowerCase().replace(/’/g, "'").match(DETAILS))].sort().join(' ');
/** Do two messages name the same numbers, days and "not"? Word overlap hardly notices these. */
export const sameDetails = (a, b) => detailsOf(a) === detailsOf(b);

// ---- Greetings: a saved reply must not greet the customer it was first written for ----

const NAME = "\\p{Lu}[\\p{L}\\p{M}'’.-]*";
const GREETING = new RegExp(`^(Dear|Hi|Hello|Hey) (?!(?:There|All|Guest|Customer|Sir|Madam|Team|Everyone)\\b)${NAME}(?: ${NAME}){0,2}(?=\\s*[,!])`, 'u');
// "Hallo Anna,", "Liebe Anna,", "Lieber Herr Weber,", "Sehr geehrte Frau Weber,"; not "Hallo zusammen," or "Liebe Gäste,"
const GREETING_DE = new RegExp(`^(?:Hallo(?: [Ll]iebe[rs]?)?|Liebe[rs]?|Sehr geehrte[rs]?|Guten Tag) (?!(?:Zusammen|Gast|Gäste|Team|Alle|Kunde|Damen|Grüße)(?![\\p{L}\\p{M}]))${NAME}(?: ${NAME}){0,2}(?=\\s*[,!])`, 'u');
const GREETING_LOCAL = /^(ආයුබෝවන්|வணக்கம்)[ ]+[^,!\n]{1,40}(?=\s*[,!])/u;
/** "Dear Anna," -> "Dear Guest,", "Liebe Anna," -> "Hallo,". personalizeGreeting (ai.js) puts the right name back when the reply is used. */
export function generalizeReply(reply) {
  const text = String(reply ?? '').trim();
  return text
    .replace(GREETING, (_m, word) => (/^dear/i.test(word) ? 'Dear Guest' : detectLanguage(text) === 'de' ? 'Hallo' : /^hello/i.test(word) ? 'Hello' : 'Hi there'))
    .replace(GREETING_DE, 'Hallo')
    .replace(GREETING_LOCAL, '$1');
}
export const namesAPerson = (reply) => generalizeReply(reply) !== String(reply ?? '').trim();

/** A reply as a lesson. nameLeft: the customer's name is still somewhere in it, so a person must take it out. */
export function lessonReply(sent, name) {
  const reply = generalizeReply(sent);
  const parts = String(name ?? '').toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  const said = new Set(reply.toLowerCase().split(/[^\p{L}\p{M}]+/u));
  return { reply, nameLeft: parts.some((w) => said.has(w)) };
}

// ---- Suggested examples ----

const COVERED = 0.85; // an example this close already teaches the answer

/**
 * drafts: Claude drafts a person sent without a change, newest first:
 * [{ messageId, conversationId, question, reply, channel, category, language, name, at }].
 * The same question is suggested once, with its newest reply; the most asked question comes first.
 */
export function suggestExamples(drafts, examples = []) {
  const known = (d) => examples.some((e) => (e.channel === 'any' || e.channel === d.channel) && alike(e.customerMessage, d.question) >= COVERED);
  const open = drafts.filter((d) => d.question.trim() && d.reply.trim() && !known(d));
  return groupSimilar(open, (d) => d.question, { same: (a, b) => a.channel === b.channel && a.language === b.language }).map((group) => {
    const [{ question, reply: sent, channel, category, language, conversationId, name, at }] = group;
    return { messageIds: group.map((d) => d.messageId), count: group.length, question, ...lessonReply(sent, name), channel, category, language, conversationId, at };
  }).sort((a, b) => b.count - a.count || new Date(b.at) - new Date(a.at));
}

export async function loadSuggestions(now = new Date()) {
  const sent = await Message.find({
    direction: 'outbound', status: 'sent', sentBy: 'ai_approved', 'ai.model': /^claude/, 'ai.originalDraft': { $in: [null, ''] },
    learnStatus: { $exists: false }, createdAt: { $gte: new Date(now.getTime() - 90 * DAY) },
  }).sort({ createdAt: -1 }).limit(300).lean();
  if (!sent.length) return [];
  const ids = [...new Set(sent.map((m) => String(m.conversation)))];
  const [convos, messages, examples] = await Promise.all([
    Conversation.find({ _id: { $in: ids } }).populate('contact', 'name language').lean(),
    Message.find({ conversation: { $in: ids }, status: { $in: ['received', 'sent'] } }).select('conversation direction body createdAt').sort({ createdAt: 1 }).lean(),
    TrainingExample.find({ active: true }).select('customerMessage channel').lean(),
  ]);
  const byConvo = new Map(ids.map((id) => [id, []]));
  for (const m of messages) byConvo.get(String(m.conversation)).push(m);
  const info = new Map(convos.map((c) => [String(c._id), c]));
  return suggestExamples(sent.flatMap((m) => {
    const c = info.get(String(m.conversation));
    if (!c) return [];
    // Everything the customer wrote since our last message: waiting WhatsApp messages are answered together.
    const before = byConvo.get(String(m.conversation)).filter((x) => x.createdAt < m.createdAt);
    const question = before.slice(before.findLastIndex((x) => x.direction === 'outbound') + 1).map((x) => x.body).join('\n');
    return [{ messageId: m._id, conversationId: c._id, question, reply: m.body, channel: c.channel, category: c.category, language: c.contact?.language || '', name: c.contact?.name, at: m.createdAt }];
  }), examples);
}

// ---- Missing knowledge ----

/** Save the question Claude could not answer. Never stops the customer's message. */
export async function recordGap({ analysis, conversation, message }) {
  const question = analysis.knowledge_gap && analysis.category !== 'spam' && String(analysis.gap_question ?? '').trim().slice(0, 200);
  if (!question) return;
  try {
    await KnowledgeGap.create({ question, category: analysis.category, language: analysis.language, conversation, message });
  } catch (err) {
    console.warn(`[ai] Missing knowledge could not be saved: ${err.message}`);
  }
}

/** gaps: newest first. The same question once, the most asked first. */
export const groupGaps = (gaps) => groupSimilar(gaps, (g) => g.question, { min: 0.6 })
  .map((group) => ({ ids: group.map((g) => g._id), question: group[0].question, count: group.length, at: group[0].createdAt, conversationId: group[0].conversation }))
  .sort((a, b) => b.count - a.count || new Date(b.at) - new Date(a.at));

// ---- Examples that need a look ----

const UNITS = ['night', 'lesson', 'day', 'person', 'hour', 'board'];
const nameWords = (name) => name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2).map((w) => w.replace(/s$/, ''));

/**
 * Prices in a text that do not fit the live price list: [{ said, item, live }] (item: the package the line names).
 * Price codes like {{price:id}} always fit. "$165" fits $55 per night (3 nights); "$60 per night" does not.
 */
export function priceConflicts(text, prices = []) {
  const list = prices.filter((p) => p.rate > 0);
  const listCurrency = CURRENCY[config.prices.currency.trim().toLowerCase()];
  const found = new Map();
  for (const line of list.length ? String(text).split(/\n|(?<=[.!?])\s+/) : []) {
    const named = list.filter((p) => nameWords(p.name).every((w) => line.toLowerCase().includes(w)));
    for (const { currency, value, text: said, after } of readMoney(line)) {
      if (currency !== listCurrency || !value) continue;
      const unit = UNITS.find((u) => new RegExp(`^\\s*(/|per|an?|each)\\s*${u}`, 'i').test(after));
      const options = (named.length ? named : list).filter((p) => !unit || p.unit?.toLowerCase().includes(unit));
      const fits = options.some((p) => (unit ? value === p.rate : Number.isInteger(Math.round((value / p.rate) * 1e6) / 1e6)));
      if (!fits) found.set(said, { said, ...(named.length && { item: named[0].name, live: formatPrice(named[0]) }) });
    }
  }
  return [...found.values()];
}

/** examples as stored (with their price codes). Returns Map(id -> { duplicateOf?, unused?, prices? }) for the active ones. */
export function exampleFlags(examples, prices = [], now = new Date()) {
  const active = examples.filter((e) => e.active !== false).sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
  const old = (date) => !date || now - new Date(date) > 30 * DAY;
  return new Map(active.map((e, i) => {
    const flags = {};
    // Only the newer one of two is marked, with the question of the older one.
    const twin = active.slice(0, i).find((x) => (x.channel === e.channel || [x.channel, e.channel].includes('any')) && alike(x.customerMessage, e.customerMessage) >= COVERED && sameDetails(x.customerMessage, e.customerMessage));
    if (twin) flags.duplicateOf = twin.customerMessage;
    if (old(e.createdAt) && old(e.lastUsedAt)) flags.unused = true;
    const wrong = priceConflicts(e.idealReply, prices);
    if (wrong.length) flags.prices = wrong;
    return [String(e._id), flags];
  }));
}
