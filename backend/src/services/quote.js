import { kindFromUnit, money, packageLines } from './priceSync.js';

/**
 * Quotes for booking and price questions (offline brain), built from the live package list.
 *
 * readRequest() finds what the customer asks for: surf level, date or dates, how many lessons / days /
 * nights / hours, how many people, which kind of package, and whether they want the best price.
 * buildQuote() picks the packages that fit (by the level each package is made for), works out the
 * total, and writes a short reply: one sentence, the matching packages as cards, and the next step.
 * It answers only when the message has something specific to quote for; otherwise it returns null and
 * the agent answers from the knowledge base as before.
 */

const WORD_NUMBERS = { one: 1, a: 1, an: 1, single: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fourteen: 14 };
const N = '(\\d{1,3}|one|an?|single|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fourteen)';
const num = (s) => (/^\d+$/.test(s) ? Number(s) : WORD_NUMBERS[s] ?? null);

const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const monthIndex = (m) => MONTHS.indexOf(m.slice(0, 3));
const D = '(\\d{1,2})(?:st|nd|rd|th)?';
const TO = '\\s*(?:-|–|—|to|till|until)\\s*';
const DAY_MS = 86_400_000;

/** Today in the business's time zone, as a UTC midnight date. */
function today(now, timeZone) {
  const [y, m, d] = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now).split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

/** The next date with this month and day that is not in the past. */
function upcoming(month, day, from) {
  const year = new Date(from).getUTCFullYear();
  for (const y of [year, year + 1]) {
    const t = Date.UTC(y, month, day);
    if (new Date(t).getUTCDate() === day && t >= from) return t;
  }
  return null;
}

/** "december 24", "24th dec", "jan 12 to 20", "12-20 january", "12 jan - 3 feb", "today", "tomorrow". */
export function readDates(lower, { now = new Date(), timeZone = 'Asia/Colombo' } = {}) {
  const from = today(now, timeZone);
  const range = (m1, d1, m2, d2) => {
    const start = upcoming(monthIndex(m1), Number(d1), from);
    if (start == null) return null;
    let end = Date.UTC(new Date(start).getUTCFullYear(), monthIndex(m2), Number(d2));
    if (end <= start) end = Date.UTC(new Date(start).getUTCFullYear() + 1, monthIndex(m2), Number(d2));
    const nights = Math.round((end - start) / DAY_MS);
    return nights > 0 && nights <= 90 ? { start, end, nights } : null;
  };
  let m;
  if ((m = lower.match(new RegExp(`\\b${MONTH}\\s+${D}${TO}${MONTH}\\s+${D}\\b`)))) return range(m[1], m[2], m[3], m[4]);
  if ((m = lower.match(new RegExp(`\\b${D}\\s+(?:of\\s+)?${MONTH}${TO}${D}\\s+(?:of\\s+)?${MONTH}\\b`)))) return range(m[2], m[1], m[4], m[3]);
  if ((m = lower.match(new RegExp(`\\b${MONTH}\\s+${D}${TO}${D}\\b`)))) return range(m[1], m[2], m[1], m[3]);
  if ((m = lower.match(new RegExp(`\\b${D}${TO}${D}\\s+(?:of\\s+)?${MONTH}\\b`)))) return range(m[3], m[1], m[3], m[2]);
  const single = (mo, d) => { const start = upcoming(monthIndex(mo), Number(d), from); return start == null ? null : { start, end: null, nights: null }; };
  if ((m = lower.match(new RegExp(`\\b${MONTH}\\s+${D}\\b`)))) return single(m[1], m[2]);
  if ((m = lower.match(new RegExp(`\\b${D}\\s+(?:of\\s+)?${MONTH}\\b`)))) return single(m[2], m[1]);
  if (/\btomorrow\b/.test(lower)) return { start: from + DAY_MS, end: null, nights: null };
  if (/\btoday\b/.test(lower)) return { start: from, end: null, nights: null };
  return null;
}

const fmt = (t, opts) => new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...opts }).format(new Date(t));
/** "Thursday, 24 December" or "12–20 January" / "28 December – 3 January". */
export function dateLabel(dates) {
  if (!dates) return '';
  if (!dates.end) return fmt(dates.start, { weekday: 'long', day: 'numeric', month: 'long' });
  const sameMonth = fmt(dates.start, { month: 'long' }) === fmt(dates.end, { month: 'long' });
  return sameMonth
    ? `${fmt(dates.start, { day: 'numeric' })}–${fmt(dates.end, { day: 'numeric', month: 'long' })}`
    : `${fmt(dates.start, { day: 'numeric', month: 'long' })} – ${fmt(dates.end, { day: 'numeric', month: 'long' })}`;
}

/** Everything a quote needs from the customer's message. */
export function readRequest(text, opts = {}) {
  const lower = ` ${String(text).toLowerCase().replace(/[’']/g, "'")} `;
  // "1 lesson", "five nights" (not "a lesson": that is a question about the price, not a quantity)
  const count = (unit) => { const m = lower.match(new RegExp(`\\b${N}\\s+(?:surf(?:ing)?\\s+)?${unit}\\b`)); return m && !/^an?$/.test(m[1]) ? num(m[1]) : null; };

  // Beginner first: "never surfed before" must not read as "surfed before". The word "advanced" beats
  // "intermediate", which beats softer hints: "I can already surf" is intermediate, "experienced" advanced.
  // ("until I can surf by myself" says nothing about the level.)
  const level = /\bbeginners?\b|\bnever (been )?surf|\bfirst time\b|\bnew to surf|\bno experience\b|\blearn(ing)? (to|how to) surf|\bcan'?t surf\b/.test(lower) ? 'beginner'
    : /\badvanced\b(?! (payment|booking|notice))|\badvance surf|\bexpert\b|\bpro surfer/.test(lower) ? 'advanced'
      : /\bintermediate\b|\bsome experience\b|\bsurfed (a few times|before)\b|\b(i|we) can (already )?surf\b|\balready surf/.test(lower) ? 'intermediate'
        : /\bexperienced\b|\bgood surfers?\b/.test(lower) ? 'advanced'
          : null;

  let dates = readDates(lower, opts);
  let nights = count('nights?') ?? dates?.nights ?? null;
  // "4 nights from 2 feb": the stay runs 2-6 February
  if (dates && !dates.end && nights) dates = { ...dates, end: dates.start + nights * DAY_MS, nights };
  let days = count('days?');
  if (/\b(a|one) week\b/.test(lower)) { nights ??= 7; days ??= 7; }
  const lessons = count('lessons?') ?? count('sessions?') ?? count('class(?:es)?');
  const hours = count('hours?');

  let people = null;
  let m;
  if ((m = lower.match(new RegExp(`\\b${N}\\s+(?:people|persons|pax|adults|guests|friends|of us|surfers)\\b`)))) people = num(m[1]);
  else if ((m = lower.match(new RegExp(`\\b(?:we are|we're|group of|family of|party of)\\s+${N}\\b`)))) people = num(m[1]);
  else if (/\b(couple|me and my (wife|husband|partner|girlfriend|boyfriend|friend))\b|\btwo of us\b/.test(lower)) people = 2;
  else if (/\b(just me|only me|myself|alone|solo)\b/.test(lower) || (/\b(i|i'm|im|i am|i'd)\b/.test(lower) && !/\b(we|us|our|my (wife|husband|partner|friends?|family|kids|children|son|daughter|girlfriend|boyfriend))\b/.test(lower))) people = 1;

  // "We want to stay 10-17 February with lessons every day": a surf + stay package (lessons are included),
  // not single lessons. "We are staying in Mirissa" is somewhere else, so there only the lessons count.
  const stayWithLessons = nights >= 2 && /\b(stay|staying|accommodation|room|rooms|surf camp)\b(?! (in|near) (?!your|the villa))/.test(lower)
    && /\blessons?\b|\bclass(es)?\b|\bsessions?\b/.test(lower);

  const product = stayWithLessons && !/\bcourse\b|\bguid(e|es|ed|ing)\b/.test(lower) ? 'stay' : /\bguid(e|es|ed|ing)\b|\bsurf (trip|spots)\b/.test(lower) ? 'guiding'
    : /\bcourse\b/.test(lower) ? 'course'
      : /\blessons?\b|\bclass(es)?\b|\bsessions?\b/.test(lower) ? 'lesson'
        : /\b(rent|rental|hire)\b/.test(lower) && /\bboards?\b|\bsurfboards?\b/.test(lower) ? 'rental'
          : /\broom only\b|\bjust (a )?room\b/.test(lower) ? 'room'
            : /\b(stay|accommodation|villa|room|rooms|nights?|camp|hotel)\b/.test(lower) ? 'stay'
              : null;

  // Packages named in the message ("surf relax"), matched on the whole name
  const named = (opts.items || []).filter((i) => i.name && lower.includes(` ${i.name.toLowerCase()}`)).map((i) => i.id);
  // "cheapest" asks for the best price; "is it cheaper if I buy 10?" is a question about lesson packs.
  const bestPrice = /\bbest (price|prices|deal|value|rate)s?\b|\bcheap(est)?\b|\bbudget\b|\blowest\b|\baffordable\b/.test(lower);
  // Asking for a price or a booking (not a general question such as "can I do 2 lessons a day?")
  const wantsQuote = /\bhow much\b|\bprices?\b|\bpricing\b|\bcosts?\b|\brates?\b|\bquot(e|ation)\b|\btotal\b|\bbook(ing)?\b|\breserv(e|ation)\b|\bavailab(le|ility)\b|\bwant(ed)?\b|\bwanna\b|\bwould like\b|\bi'?d like\b|\binterested\b|\blooking for\b|\boptions?\b|\bgive me\b|\bsend me\b|\bkiyada\b|\bona\b|\boni\b/.test(lower);
  // A general yes/no or how/what question ("Is it possible to do 2 lessons a day?", "What do I bring tomorrow?")
  const ask = lower.trim().replace(/^(hi|hello|hey|dear [^,]*|good (morning|afternoon|evening))\b[\s,!.]*/, '');
  const generalQuestion = /^(is it|is there|are there|can i|can we|could i|could we|do i|do we|do you|does|how many|how long|what|when|where|why|which|will i|should i)\b/.test(ask);
  return { level, dates, nights, days, lessons, hours, people, product, bestPrice, named, wantsQuote, generalQuestion };
}

// ---------------------------------------------------------------------------

const PRODUCT_KIND = { lesson: 'per-lesson', course: 'per-day', guiding: 'per-person', rental: 'per-hour', stay: 'per-night', room: 'on-request' };
const PRODUCT_LABEL = { lesson: 'surf lessons', course: 'surf course', guiding: 'surf guiding', rental: 'board rental', stay: 'surf + stay packages', room: 'rooms' };
const DAY_KINDS = ['per-lesson', 'per-day', 'per-person'];
const titleCase = (s) => s.toLowerCase().replace(/(^|[\s+-])([a-z])/g, (_m, a, b) => a + b.toUpperCase());
const levelsOf = (item) => (item.level || '').toLowerCase();
/** Is this package made for that surf level? ("All abilities" suits everyone.) */
const suits = (item, level) => !level || /all (abilities|levels)/.test(levelsOf(item)) || levelsOf(item).includes(level);
const isSurfLevel = (item) => /beginner|intermediate|advanced|all (abilities|levels)/.test(levelsOf(item));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** How many units of a package the customer asks for (null = not said). */
function quantityFor(item, req) {
  switch (item.kind) {
    case 'per-night': return req.nights;
    case 'per-lesson': return req.lessons;
    case 'per-day': return req.days ?? (req.dates && !req.dates.end ? 1 : null);
    case 'per-hour': return req.hours;
    default: return null;
  }
}
const UNIT_WORD = { 'per-night': 'night', 'per-lesson': 'lesson', 'per-day': 'day', 'per-hour': 'hour' };

/** The price shown on the card: the total when the customer said how much and for how many, else the price as listed. */
function priced(item, req) {
  const qty = quantityFor(item, req);
  const people = req.people || 1;
  const each = !req.people && item.kind !== 'per-hour'; // number of people not known: show the price for one person
  const perPerson = item.kind !== 'per-hour';
  if (!(item.rate > 0)) return { item, total: null, price: 'price on request', lead: '' };
  if (item.kind === 'per-person') {
    return people > 1
      ? { item, total: item.rate * people, price: `${money(item.rate * people)} total`, lead: `${money(item.rate)} per person × ${people} people` }
      : { item, total: item.rate, price: `${money(item.rate)} ${item.unit}`.trim(), lead: '' };
  }
  if (qty && (qty > 1 || people > 1 || each && qty > 1)) {
    const total = item.rate * qty * (perPerson ? people : 1);
    const parts = [`${money(item.rate)} ${item.unit}`.trim(), `× ${plural(qty, UNIT_WORD[item.kind])}`];
    if (perPerson && people > 1) parts.push(`× ${people} people`);
    return { item, total, price: `${money(total)} ${each ? 'per person' : 'total'}`, lead: parts.join(' ') };
  }
  return { item, total: item.rate * (qty || 1), price: `${money(item.rate)} ${item.unit}`.trim(), lead: '' };
}

/**
 * Build a quote reply, or null when the message has nothing specific to quote for
 * (then the knowledge base answers as before).
 */
export function buildQuote(text, list = [], opts = {}) {
  if (!list?.length) return null;
  // Prices saved before "kind" was kept: work it out from the unit.
  const items = list.map((i) => (i.kind ? i : { ...i, kind: kindFromUnit(i.rate, i.unit) }));
  const req = readRequest(text, { ...opts, items });
  const specific = req.level || req.dates || req.nights || req.days || req.lessons || req.hours || (req.people && req.people > 1) || req.bestPrice;
  if (!specific) return null;
  // Only when the customer asks for a price or a booking: in words ("how much", "I want", "book"), with dates
  // and how many, or with how many in a request that is not a general question.
  const quantity = req.nights || req.days || req.lessons || req.hours || (req.people && req.people > 1);
  if (!(req.wantsQuote || req.bestPrice || (req.dates && quantity) || (quantity && !req.generalQuestion))) return null;
  const byKind = (kind) => items.filter((i) => i.kind === kind);

  // 1. Which packages the customer is asking about: the ones they named, else by kind
  let wanted;
  const named = items.filter((i) => req.named.includes(i.id));
  // A name used twice ("SURF COURSE" as a stay and as a day course): nights mean the stay.
  const namedFit = named.length > 1 ? named.filter((i) => ((req.nights || req.dates?.end) ? i.kind === 'per-night' : i.kind !== 'per-night')) : named;
  if (namedFit.length) wanted = namedFit;
  else if (req.product) wanted = byKind(PRODUCT_KIND[req.product]);
  else if (req.nights >= 2 || req.dates?.end) wanted = byKind('per-night');
  else if (req.dates || req.days || req.lessons || req.level) wanted = items.filter((i) => DAY_KINDS.includes(i.kind));
  else if (req.bestPrice) wanted = items.filter((i) => i.rate > 0);
  else return null;
  if (!wanted.length) return null;
  // Board rental with no hours and no date ("rent a board for a week?"): the knowledge base answers that.
  if (wanted.every((i) => i.kind === 'per-hour') && !req.hours && !req.dates) return null;

  // 2. Keep those made for the customer's level; if none fit, suggest the ones that do
  let fits = wanted.filter((i) => suits(i, req.level));
  let mismatch = null;
  if (!fits.length && req.level) {
    mismatch = wanted;
    const pool = req.product === 'stay' ? items : items.filter((i) => DAY_KINDS.includes(i.kind) || i.kind === 'per-night');
    fits = pool.filter((i) => isSurfLevel(i) && suits(i, req.level) && i.kind !== 'per-hour');
    if (!fits.length) return null;
  }

  // 3. Prices and totals; cheapest first when the customer asks for the best price (and for stays)
  let options = fits.map((i) => priced(i, req));
  if (req.bestPrice || options.every((o) => o.item.kind === 'per-night')) options.sort((a, b) => (a.total ?? Infinity) - (b.total ?? Infinity));
  options = options.slice(0, 3);
  const extras = [];
  if (req.level === 'advanced') {
    const rental = byKind('per-hour').find((i) => !options.some((o) => o.item.id === i.id));
    if (rental) extras.push(priced(rental, { ...req, hours: req.hours }));
  }

  // 4. The reply
  const when = dateLabel(req.dates);
  const span = req.dates?.end ? ` (${plural(req.dates.nights, 'night')})` : '';
  const names = options.map((o) => titleCase(o.item.name));
  const nameList = names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}` : names[0];
  const surfer = req.level ? `${req.level === 'advanced' ? 'an' : req.level === 'intermediate' ? 'an' : 'a'} ${req.level} surfer` : '';
  let intro;
  if (mismatch) {
    const made = [...new Set(mismatch.map((i) => i.level).filter(Boolean))].join(' / ').toLowerCase();
    intro = `Our ${PRODUCT_LABEL[req.product] || 'standard packages'} are made for ${made} surfers, so for ${surfer}${when ? ` on ${when}` : ''} we recommend ${nameList}.`;
  } else if (options.length === 1 && surfer) {
    intro = `For ${surfer}${when ? ` on ${when}${span}` : ''}, we recommend ${nameList}.`;
  } else if (options.length === 1) {
    intro = `${options[0].lead ? 'Here is your quote' : 'Here are the details'}${when ? ` for ${when}${span}` : ''}.`;
  } else {
    intro = `Here are the best options for you${when ? ` for ${when}${span}` : ''}${req.bestPrice ? ', starting with the best price' : ''}.`;
  }

  const stayLength = !when && req.nights ? plural(req.nights, 'night') : '';
  const noteParts = [when ? `${when}${req.dates?.end ? `, ${plural(req.dates.nights, 'night')}` : ''}` : stayLength, req.people ? plural(req.people, 'person').replace('persons', 'people') : '', req.level ? `${req.level} level` : ''].filter(Boolean);
  const heading = `${options.length > 1 ? 'YOUR OPTIONS' : 'RECOMMENDED FOR YOU'}${noteParts.length ? ` (${noteParts.join(' · ')})` : ''}`;
  const cards = options.map((o, i) => packageLines(
    { ...o.item, name: req.bestPrice && options.length > 1 && i === 0 ? `${o.item.name} (best price)` : o.item.name },
    { price: o.price, lead: o.lead },
  ));

  const ask = [];
  if (!req.people) ask.push('how many people are joining');
  if (!req.dates) ask.push('your dates');
  else if (!req.dates.end && options.some((o) => DAY_KINDS.includes(o.item.kind))) ask.push('the time of day you prefer');
  const closing = `${ask.length ? `Please let us know ${ask.join(' and ')}, and we` : 'We'} will confirm availability${when ? ` for ${when}` : ''}${options.some((o) => o.total) ? ' and the final price' : ''}.`;

  // Fewer nights than a package allows: say so (the price shown is still per night).
  const stayNights = req.nights ?? req.dates?.nights;
  const minimum = Math.max(0, ...options.filter((o) => o.item.kind === 'per-night' && o.item.minNights > (stayNights || 0) && stayNights).map((o) => o.item.minNights));
  const minimumNote = minimum ? `Please note that the minimum stay for ${options.length > 1 ? 'these packages' : 'this package'} is ${plural(minimum, 'night')}.` : '';

  const parts = [intro, `${heading}\n${cards.join('\n')}`];
  if (extras.length) parts.push(`ALSO USEFUL\n${extras.map((o) => packageLines(o.item, { price: o.price, lead: o.lead })).join('\n')}`);
  if (minimumNote) parts.push(minimumNote);
  parts.push(closing);

  const summary = [req.level && `${req.level} surfer`, when, req.people && plural(req.people, 'person').replace('persons', 'people'), req.lessons && plural(req.lessons, 'lesson'), req.nights && !req.dates && plural(req.nights, 'night')].filter(Boolean).join(', ');
  return {
    text: parts.join('\n\n'),
    request: req,
    // Booking details beyond the level: these make a quote better than a general approved answer.
    concrete: Boolean(req.dates || req.nights || req.days || req.lessons || req.hours || (req.people && req.people > 1) || req.bestPrice),
    options: options.map((o) => ({ id: o.item.id, name: o.item.name, total: o.total })),
    reason: `Quote from live prices${summary ? ` (${summary})` : ''}: ${options.map((o) => o.item.name).join(', ')}.`,
  };
}
