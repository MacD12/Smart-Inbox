import { config } from '../config.js';
import { Setting, KnowledgeItem, TrainingExample } from '../models/index.js';

/**
 * Live prices from the business's booking system (PRICES_URL).
 *
 * - The package list is fetched on startup and every PRICES_SYNC_MINUTES, checked, and cached in the
 *   settings document, so the last good prices survive a restart or a failed fetch.
 * - It builds one knowledge item, "All packages and prices", for questions like "send me all your packages".
 * - Knowledge items and training replies can write {{price:<id>}} (for example "$55 per night"),
 *   {{rate:<id>}} ("$55") or {{rate:<id>*10}} ("$550"). They are filled in from the live list every time
 *   the agent reads them, so a price is typed once, in the booking system, and every reply follows it.
 */

export const PRICE_SOURCE = 'website-prices';
export const OVERVIEW_TITLE = 'All packages and prices (overview)';
const OVERVIEW_TAGS = [
  'all packages', 'packages', 'package', 'price list', 'prices', 'all prices', 'pricing', 'rates', 'options',
  'what do you offer', 'offers', 'services', 'full list', 'everything', 'menu', 'brochure',
];
const TIMEOUT_MS = 15_000;
const ON_REQUEST = 'price on request';
const ID = /^[a-z0-9][a-z0-9_-]{0,60}$/i;

let cache = null; // { url, fetchedAt, lastTriedAt, error, items }
let timer = null;

const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
export const money = (n) => `${config.prices.currency}${Number.isInteger(n) ? n : n.toFixed(2)}`;

// How a package is priced. Taken from the booking system ("kind"), or worked out from its unit.
const KINDS = new Set(['per-night', 'per-lesson', 'per-day', 'per-person', 'per-hour', 'on-request']);
export function kindFromUnit(rate, unit = '') {
  if (!(rate > 0)) return 'on-request';
  const u = unit.toLowerCase();
  return /night/.test(u) ? 'per-night' : /lesson/.test(u) ? 'per-lesson' : /hour/.test(u) ? 'per-hour' : /day/.test(u) ? 'per-day' : 'per-person';
}

/** Check and tidy the booking system's answer ({ ok, data: [...] } or a bare list). Throws when unusable. */
export function normalizePackages(json) {
  const list = Array.isArray(json) ? json : json?.data;
  if (!Array.isArray(list)) throw new Error('The price list has no "data" list.');
  if (json?.ok === false) throw new Error('The booking system answered ok:false.');
  const seen = new Set();
  const items = [];
  for (const p of list.slice(0, 200)) {
    const id = str(p?.id, 61).toLowerCase();
    const rate = Number(p?.rate);
    if (!ID.test(id) || seen.has(id) || !str(p?.name) || !Number.isFinite(rate) || rate < 0 || rate > 1_000_000) continue;
    seen.add(id);
    items.push({
      id,
      name: str(p.name, 120),
      category: str(p.category, 80) || 'Other',
      rate,
      unit: str(p.unit, 60),
      strapline: str(p.strapline, 160),
      level: str(p.level, 80),
      kind: KINDS.has(p.kind) ? p.kind : kindFromUnit(rate, str(p.unit, 60)),
      minNights: Number.isInteger(p.minNights) && p.minNights > 1 ? p.minNights : null,
      includes: Array.isArray(p.includes) ? p.includes.map((x) => str(x, 160)).filter(Boolean).slice(0, 12) : [],
    });
  }
  if (!items.length) throw new Error('The price list had no usable packages.');
  return items;
}

/** "$55 per night", or "price on request" when the booking system has no fixed price (rate 0). */
export function formatPrice(item) {
  if (!item || !(item.rate > 0)) return ON_REQUEST;
  return item.unit ? `${money(item.rate)} ${item.unit}` : money(item.rate);
}

const TOKEN = /\{\{\s*(price|rate)\s*:\s*([a-z0-9_-]+)\s*(?:\*\s*(\d+(?:\.\d+)?)\s*)?\}\}/gi;

/** Fill {{price:id}}, {{rate:id}} and {{rate:id*N}} from the live list. Unknown or unpriced ids become "price on request". */
export function expandPrices(text, items = []) {
  if (typeof text !== 'string' || !text.includes('{{')) return text;
  const byId = new Map(items.map((i) => [i.id, i]));
  return text.replace(TOKEN, (_m, kind, id, times) => {
    const item = byId.get(id.toLowerCase());
    if (!item || !(item.rate > 0)) return ON_REQUEST;
    if (kind.toLowerCase() === 'price') return formatPrice(item);
    return money(item.rate * (times ? Number(times) : 1));
  });
}

/** The ids a text refers to, to warn about tokens that match no package. */
export const priceTokens = (text = '') => [...String(text).matchAll(TOKEN)].map((m) => m[2].toLowerCase());

/** A message for the team when a text uses a price token that matches no package (a typo), else null. */
export async function priceTokenError(...texts) {
  const ids = [...new Set(texts.flatMap((t) => priceTokens(t)))];
  if (!ids.length) return null;
  const items = await getPriceItems();
  if (!items.length) return 'Live prices are not loaded yet, so {{price:...}} cannot be used. Set PRICES_URL in backend/.env, or write the price as text.';
  const known = new Set(items.map((i) => i.id));
  const unknown = ids.filter((id) => !known.has(id));
  return unknown.length ? `Unknown price id: ${unknown.join(', ')}. Use one of: ${[...known].join(', ')}.` : null;
}

// Lower case, plural "s" dropped: "Lessons" and "lesson" count as the same word.
const words = (s) => (String(s).toLowerCase().match(/[\p{L}\p{N}]+/gu) || []).map((w) => (w.length > 3 ? w.replace(/s$/, '') : w));
/** True when most words of a line already appear in the strapline ("1 lesson" next to "1, 3, 5, 7 or 10 lesson packs"). */
const repeats = (line, strapline) => {
  const w = words(line);
  const known = new Set(words(strapline));
  return w.length > 0 && w.filter((x) => known.has(x)).length / w.length >= 0.6;
};

/** "Level: Intermediate & Advanced" for surf levels, "All abilities" as it is; other values (a villa name) are not levels. */
export function levelLabel(item) {
  const level = item.level || '';
  if (/beginner|intermediate|advanced/i.test(level)) return `Level: ${level}`;
  return /all (abilities|levels)/i.test(level) ? level : '';
}

/**
 * One package as a card in the reply text: "- NAME: price", then (indented) an optional first line,
 * its description, and its features with its level (" · " between them).
 */
export function packageLines(item, { price = formatPrice(item), lead = '' } = {}) {
  const clean = (x) => x.replace(/[.;]+$/, '');
  const features = [...item.includes.filter((x) => !repeats(x, item.strapline)).slice(0, 4).map(clean), levelLabel(item)].filter(Boolean);
  return [
    `- ${item.name}: ${price}`,
    lead && `  ${lead}`,
    item.strapline && `  ${clean(item.strapline)}`,
    features.length && `  ${features.join(' · ')}`,
  ].filter(Boolean).join('\n');
}

/** The "All packages and prices" text, grouped by category in the booking system's order. */
export function buildOverview(items) {
  const groups = new Map();
  for (const it of items) groups.set(it.category, [...(groups.get(it.category) || []), it]);
  // One package per item: name and price on the first line, then its description and its features
  // (" · " between them) on indented lines. Readable as plain text and on WhatsApp; the email layout
  // turns it into package cards (see services/emailTemplate.js).
  const parts = ['Here are all our packages and prices.'];
  for (const [category, list] of groups) {
    const nights = list.every((i) => i.minNights) ? Math.min(...list.map((i) => i.minNights)) : null;
    const lines = list.map((i) => packageLines(i));
    // A section with one package of the same name ("BOARD RENTAL") needs no heading of its own.
    const sameName = list.length === 1 && list[0].name.toLowerCase() === category.toLowerCase();
    parts.push(`${sameName ? '' : `${category.toUpperCase()}${nights ? ` (minimum ${nights} nights)` : ''}\n`}${lines.join('\n')}`);
  }
  parts.push('Tell us your dates and how many people, and we will send you a full quote.');
  return parts.join('\n\n').slice(0, 5000);
}

async function loadCache() {
  if (cache) return cache;
  const s = await Setting.findOne({ key: 'global' }).select('livePrices').lean();
  cache = s?.livePrices?.items ? s.livePrices : { items: [] };
  return cache;
}

/** The last good price list (from memory, else from the database). Without PRICES_URL there is none, also not an old one. */
export async function getPriceItems() {
  if (!config.prices.url) return [];
  return (await loadCache()).items || [];
}

export async function getPriceStatus() {
  const c = await loadCache();
  return {
    enabled: Boolean(config.prices.url),
    url: config.prices.url,
    everyMinutes: config.prices.syncMinutes,
    fetchedAt: c.fetchedAt || null,
    lastTriedAt: c.lastTriedAt || null,
    error: c.error || null,
    items: c.items || [],
  };
}

/** Knowledge and training examples with their price tokens filled in. Copies: the stored text keeps its tokens. */
export async function withLivePrices({ knowledge = [], examples = [] }) {
  const items = await getPriceItems();
  return {
    knowledge: knowledge.map((k) => ({ ...k, content: expandPrices(k.content, items) })),
    examples: examples.map((e) => ({ ...e, idealReply: expandPrices(e.idealReply, items) })),
  };
}

/** What the agent reads for every message: active knowledge and training examples, with live prices filled in. */
export async function loadAgentKnowledge() {
  const [knowledge, examples] = await Promise.all([
    KnowledgeItem.find({ active: true }).lean(),
    TrainingExample.find({ active: true }).lean(),
  ]);
  return { ...(await withLivePrices({ knowledge, examples })), prices: await getPriceItems() };
}

async function upsertOverview(items) {
  // Title and text are rebuilt from the live list; tags are set once, so the team can add their own.
  await KnowledgeItem.findOneAndUpdate(
    { source: PRICE_SOURCE },
    { $set: { title: OVERVIEW_TITLE, content: buildOverview(items) }, $setOnInsert: { source: PRICE_SOURCE, active: true, tags: OVERVIEW_TAGS } },
    { upsert: true, setDefaultsOnInsert: true },
  );
}

function describeChanges(before = [], after = []) {
  const old = new Map(before.map((i) => [i.id, i]));
  const changes = [];
  for (const i of after) {
    const o = old.get(i.id);
    if (!o) changes.push(`${i.name} added (${formatPrice(i)})`);
    else if (o.rate !== i.rate || o.unit !== i.unit) changes.push(`${i.name} ${formatPrice(o)} -> ${formatPrice(i)}`);
    old.delete(i.id);
  }
  for (const o of old.values()) changes.push(`${o.name} removed`);
  return changes;
}

let inFlight = null;
/** Fetch the price list now. A failure keeps the last good prices and records the error. */
export function syncPrices() {
  return (inFlight ??= runSync().finally(() => { inFlight = null; }));
}

async function runSync() {
  if (!config.prices.url) return getPriceStatus();
  const previous = await getPriceItems();
  const now = new Date();
  try {
    const res = await fetch(config.prices.url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`The booking system answered HTTP ${res.status}.`);
    const items = normalizePackages(await res.json());
    cache = { url: config.prices.url, fetchedAt: now, lastTriedAt: now, error: null, items };
    await Setting.updateOne({ key: 'global' }, { $set: { livePrices: cache } }, { upsert: true });
    await upsertOverview(items);
    const changes = describeChanges(previous, items);
    if (changes.length && previous.length) console.log(`[prices] updated: ${changes.join('; ')}`);
  } catch (err) {
    const error = err.name === 'TimeoutError' ? 'The booking system did not answer in time.' : err.message;
    console.warn(`[prices] sync failed: ${error} (keeping the last good prices)`);
    cache = { ...(await loadCache()), lastTriedAt: now, error };
    await Setting.updateOne({ key: 'global' }, { $set: { 'livePrices.lastTriedAt': now, 'livePrices.error': error } }, { upsert: true });
  }
  return getPriceStatus();
}

export function startPriceSync() {
  if (!config.prices.url || timer) return;
  syncPrices();
  timer = setInterval(syncPrices, config.prices.syncMinutes * 60_000);
  timer.unref();
}

/** Tests only: forget the in-memory copy. */
export const resetPriceCache = () => { cache = null; };
