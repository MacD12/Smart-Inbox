/**
 * Agent tracking and training helpers (pure functions, no database), used by routes/agent.js,
 * the pipeline and the AI.
 */

// ---- Training examples: find the ones most similar to a new message ----

// \p{M}: the vowel signs of Sinhala and Tamil are part of the word.
const words = (text) => new Set(String(text || '').toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter((w) => w.length > 2));

/** 0..1 overlap of the words of two texts (cosine on word sets). Works for Sinhala and Tamil too. */
export function similarity(a, b) {
  const A = words(a);
  const B = words(b);
  if (!A.size || !B.size) return 0;
  let shared = 0;
  for (const w of A) if (B.has(w)) shared += 1;
  return shared / Math.sqrt(A.size * B.size);
}

/** Up to n active examples that look like `text`, best first: [{ example, score }]. */
export function pickExamples(text, examples = [], { channel, n = 5, minScore = 0.2 } = {}) {
  return examples
    .filter((e) => e.active !== false && (!e.channel || e.channel === 'any' || !channel || e.channel === channel))
    .map((example) => ({ example, score: similarity(text, example.customerMessage) + (example.channel === channel ? 0.02 : 0) }))
    .filter((x) => x.score >= minScore)
    .sort((a, b) => b.score - a.score)
    .slice(0, n);
}

// ---- Performance: what happened to every reply the agent wrote ----

/**
 * Outcome of one outbound message:
 * auto      sent by the AI alone
 * approved  AI draft sent exactly as written
 * edited    AI draft changed by a person, then sent
 * rejected  AI draft thrown away
 * manual    written by a person (no AI draft)
 * pending   AI draft still waiting
 * away      automatic away message (not counted as an AI answer)
 */
export function outcomeOf(m) {
  if (/away message/i.test(m.ai?.reason || '')) return 'away';
  if (m.sentBy === 'ai_auto') return 'auto';
  if (m.status === 'draft') return 'pending';
  if (m.status === 'rejected') return m.sentBy === 'ai_approved' ? 'rejected' : 'other';
  if (m.sentBy === 'ai_approved') return 'approved';
  if (m.sentBy === 'human') return m.ai?.originalDraft ? 'edited' : 'manual';
  return 'other';
}

const OUTCOMES = ['auto', 'approved', 'edited', 'rejected', 'manual', 'pending'];
const empty = () => Object.fromEntries(OUTCOMES.map((k) => [k, 0]));
const rate = (a, b) => (b ? Math.round((a / b) * 1000) / 1000 : null);

function summarize(c) {
  const reviewed = c.approved + c.edited + c.rejected;
  const aiReplies = c.auto + reviewed;
  return {
    ...c,
    reviewed,
    aiReplies,
    acceptedRate: rate(c.approved, reviewed), // drafts a person sent exactly as written
    editedRate: rate(c.edited, reviewed),
    rejectedRate: rate(c.rejected, reviewed),
    autoRate: rate(c.auto, c.auto + c.approved + c.edited + c.manual), // share of sent replies the AI sent alone
  };
}

export const CONFIDENCE_BUCKETS = [
  { key: '0-50', min: 0, max: 0.5 },
  { key: '50-70', min: 0.5, max: 0.7 },
  { key: '70-85', min: 0.7, max: 0.85 },
  { key: '85-95', min: 0.85, max: 0.95 },
  { key: '95-100', min: 0.95, max: 1.01 },
];

export const dayKey = (date, timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);

/**
 * Group a decision reason (see rules.js) into a stable code the dashboard can translate.
 * detail = the message type for category rules, or the AI's own words when it asked for a person.
 */
const REASON_RULES = [
  [/simple backup answer/i, 'backup'], // first: the rest of this reason can contain any of the words below
  [/below the .*threshold/i, 'lowConfidence'],
  [/messages are never auto-sent/i, 'neverAuto'],
  [/is not in the auto-send list/i, 'notInList'],
  [/Draft and approve mode/i, 'draftMode'],
  [/Kill switch/i, 'killSwitch'],
  [/VIP contact/i, 'vip'],
  [/Negative sentiment/i, 'negative'],
  [/rate limit/i, 'rateLimit'],
  [/No reply text/i, 'noReply'],
];
export function reasonCode(reason = '') {
  // "Answered locally: matches a training example (91% similar). Channel is in Draft..." counts under its real reason.
  const text = String(reason).replace(/\s*\(simulated:[^)]*\)\s*$/, '').replace(/^Answered locally:[^.]*\.\s*/, '').trim();
  for (const [re, code] of REASON_RULES) {
    if (re.test(text)) {
      const category = code === 'neverAuto' || code === 'notInList' ? text.match(/"([^"]+)"/)?.[1] : null;
      return { code, detail: category || null };
    }
  }
  return { code: 'ai', detail: text.slice(0, 140) || null };
}

/**
 * Turn outbound messages into the Agent → Performance numbers.
 * messages: outbound messages with { createdAt, status, sentBy, ai, learnStatus, conversation }
 * convoInfo: Map(conversationId -> { channel, category, language })
 */
export function computePerformance({ messages, convoInfo = new Map(), inboundCount = 0, days = 30, now = new Date(), timeZone = 'UTC', settings = {}, demoAI = false, knowledgeCount = 0, examples = [] }) {
  const total = empty();
  const byCategory = {};
  const byChannel = {};
  const byLanguage = {};
  const reasons = {};
  const buckets = CONFIDENCE_BUCKETS.map((b) => ({ ...b, reviewed: 0, approved: 0 }));
  const dayList = [];
  for (let i = days - 1; i >= 0; i -= 1) dayList.push(dayKey(new Date(now.getTime() - i * 864e5), timeZone));
  const daily = Object.fromEntries(dayList.map((d) => [d, { date: d, auto: 0, approved: 0, edited: 0, rejected: 0 }]));
  let confSum = 0;
  let confN = 0;
  let failed = 0;
  let toReview = 0;

  for (const m of messages) {
    const o = outcomeOf(m);
    if (!OUTCOMES.includes(o)) continue;
    if (m.status === 'failed') failed += 1;
    const info = convoInfo.get(String(m.conversation)) || {};
    total[o] += 1;
    for (const [group, key] of [[byCategory, info.category || 'other'], [byChannel, info.channel || 'email'], [byLanguage, info.language || 'en']]) {
      group[key] ??= empty();
      group[key][o] += 1;
    }
    const day = daily[dayKey(new Date(m.createdAt), timeZone)];
    if (day && o in day) day[o] += 1;

    const conf = m.ai?.confidence;
    if (typeof conf === 'number' && ['auto', 'approved', 'edited', 'rejected', 'pending'].includes(o)) { confSum += conf; confN += 1; }
    if (typeof conf === 'number' && ['approved', 'edited', 'rejected'].includes(o)) {
      const b = buckets.find((x) => conf >= x.min && conf < x.max);
      if (b) { b.reviewed += 1; if (o === 'approved') b.approved += 1; }
    }
    if (['approved', 'edited', 'rejected', 'pending'].includes(o) && m.ai?.reason) {
      const { code, detail } = reasonCode(m.ai.reason);
      const r = (reasons[code] ??= { code, n: 0, details: {} });
      r.n += 1;
      if (detail) r.details[detail] = (r.details[detail] || 0) + 1;
    }
    if (['edited', 'rejected'].includes(o) && !m.learnStatus) toReview += 1;
  }

  const summary = summarize(total);
  const table = (obj) => Object.entries(obj).map(([key, c]) => ({ key, ...summarize(c) })).sort((a, b) => b.aiReplies + b.manual - (a.aiReplies + a.manual));
  const categories = table(byCategory);
  const threshold = settings.confidenceThreshold ?? 0.85;
  const calibration = buckets.map(({ key, min, max, reviewed, approved }) => ({
    key, min, max: Math.min(max, 1), reviewed, approved, acceptedRate: rate(approved, reviewed), containsThreshold: threshold >= min && threshold < max,
  }));

  return {
    days,
    inbound: inboundCount,
    totals: { ...summary, failed, avgConfidence: confN ? Math.round((confSum / confN) * 1000) / 1000 : null },
    daily: dayList.map((d) => daily[d]),
    calibration,
    threshold,
    byCategory: categories,
    byChannel: table(byChannel),
    byLanguage: table(byLanguage),
    reasons: Object.values(reasons)
      .map(({ code, n, details }) => ({ code, n, details: Object.entries(details).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([d]) => d) }))
      .sort((a, b) => b.n - a.n),
    training: {
      examples: examples.length,
      activeExamples: examples.filter((e) => e.active !== false).length,
      exampleUses: examples.reduce((s, e) => s + (e.uses || 0), 0),
      knowledge: knowledgeCount,
      toReview,
    },
    suggestions: suggest({ summary, categories, calibration, threshold, settings, demoAI, toReview, knowledgeCount }),
  };
}

const AUTO_OK = ['faq', 'lead', 'support', 'project_update', 'other']; // complaint/payment/personal never auto-send

/** Plain advice codes; the dashboard translates them. */
export function suggest({ summary, categories, calibration, threshold, settings = {}, demoAI, toReview, knowledgeCount }) {
  const out = [];
  if (demoAI) out.push({ code: 'offlineBrain' });
  if (knowledgeCount < 5) out.push({ code: 'fewKnowledge', n: knowledgeCount });
  if (toReview > 0) out.push({ code: 'reviewEdits', n: toReview });
  for (const c of categories) {
    if (c.reviewed >= 5 && (c.edited + c.rejected) / c.reviewed >= 0.4) {
      out.push({ code: 'weakCategory', category: c.key, rate: Math.round(((c.edited + c.rejected) / c.reviewed) * 100), n: c.reviewed });
    }
    if (AUTO_OK.includes(c.key) && !settings.autoSendCategories?.includes(c.key) && c.reviewed >= 10 && c.acceptedRate >= 0.9) {
      out.push({ code: 'enableAuto', category: c.key, rate: Math.round(c.acceptedRate * 100), n: c.reviewed });
    }
  }
  const mid = calibration.find((b) => b.key === '70-85');
  if (mid && threshold >= 0.85 && mid.reviewed >= 10 && mid.acceptedRate >= 0.9) out.push({ code: 'lowerThreshold', rate: Math.round(mid.acceptedRate * 100), n: mid.reviewed });
  const high = calibration.filter((b) => b.min >= 0.85);
  const highReviewed = high.reduce((s, b) => s + b.reviewed, 0);
  const highApproved = high.reduce((s, b) => s + b.approved, 0);
  if (highReviewed >= 10 && highApproved / highReviewed < 0.7) out.push({ code: 'raiseThreshold', rate: Math.round((highApproved / highReviewed) * 100), n: highReviewed });
  if (summary.reviewed >= 20 && summary.acceptedRate >= 0.9 && Object.values(settings.channelModes || {}).every((m) => m !== 'auto')) {
    out.push({ code: 'readyForAuto', rate: Math.round(summary.acceptedRate * 100), n: summary.reviewed });
  }
  if (!out.length && summary.reviewed < 10) out.push({ code: 'needMoreData', n: summary.reviewed });
  return out;
}
