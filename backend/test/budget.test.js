/** The budget guard, the fallbacks and the queue in front of Claude. Fake clients only: never calls the real Claude. */
import { test, before, beforeEach, after, describe, mock } from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import mongoose from 'mongoose';

process.env.ADMIN_TOKEN = 'test-token';
process.env.NODE_ENV = 'test';
const { config } = await import('../src/config.js');
const { analyzeMessage, checkClaude, setClaudeClient } = await import('../src/services/ai.js');
const { accountStop, createQueue, patientFetch, retryAfterMs, stopCode } = await import('../src/services/claudeGate.js');
const { aiLimits, aiSpend, aiStatus, budgetState, forgetAlerts } = await import('../src/services/budget.js');
const { recordAiCall } = await import('../src/services/aiCalls.js');
const { decide } = await import('../src/services/rules.js');
const { reasonCode } = await import('../src/services/training.js');
const { bus } = await import('../src/services/events.js');
const { processInbound } = await import('../src/services/pipeline.js');
const { AiCall, AuditLog, KnowledgeItem, Message, Setting } = await import('../src/models/index.js');

const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-5-5';
const MINUTE = 60_000;
const real = { model: config.claude.model, escalateModel: config.claude.escalateModel, warn: console.warn };
const settings = { tone: 'Friendly', channelModes: { email: 'auto' }, autoSendCategories: ['faq', 'lead', 'other'], confidenceThreshold: 0.5, maxAutoRepliesPerContactPerHour: 5 };
const knowledge = [{ title: 'Is there Wi-Fi?', tags: ['wifi'], content: 'Yes, free Wi-Fi.' }];
const prices = [{ id: 'relax', name: 'SURF RELAX', kind: 'per-night', rate: 55, unit: 'per night', minNights: 3, level: 'Beginner & Intermediate', includes: [] }];
const good = { category: 'faq', urgency: 'normal', sentiment: 'neutral', language: 'en', confidence: 0.95, needs_human: false, reason: 'x', reply: 'Yes, we have Wi-Fi.', task_title: null };
const apiError = (status, { type = 'x', message = 'the words of Claude', code, headers } = {}) => Anthropic.APIError.generate(
  status, { type: 'error', error: { type, message, ...(code && { details: { error_code: code } }) } }, undefined, new Headers(headers),
);

let asked; // the model of every call
let reply; // what the fake Claude does: part of the answer, or an Error
/** Keep the gate as it is and only change what Claude answers. */
const fake = () => ({
  models: { retrieve: async () => { asked.push('lookup'); return {}; } },
  beta: { messages: { create: async (body) => {
    asked.push(body.model);
    const r = typeof reply === 'function' ? await reply(body) : reply;
    if (r instanceof Error) throw r;
    return { stop_reason: 'end_turn', model: body.model, usage: { input_tokens: 1000, output_tokens: 100 }, content: [{ type: 'text', text: JSON.stringify({ ...good, ...r }) }] };
  } } },
});
const ask = (over = {}) => analyzeMessage({ channel: 'email', contact: { name: 'Anna' }, text: 'Is there wifi?', settings, knowledge, prices, businessName: 'Surf School', ...over });
const actionOf = (analysis) => decide({ analysis, settings, channel: 'email', contact: {} }).action;

beforeEach(() => {
  Object.assign(config.claude, { apiKey: 'test-key', model: HAIKU, escalateModel: SONNET });
  console.warn = () => {};
  asked = [];
  reply = {};
  setClaudeClient(fake()); // also opens the gate
});
after(() => {
  Object.assign(config.claude, { apiKey: '', model: real.model, escalateModel: real.escalateModel });
  console.warn = real.warn;
  setClaudeClient(undefined);
});

// ---- The queue ----

test('queue: never more than 3 at the same time, in order, and a failed job gives its place free', async () => {
  const queue = createQueue(3);
  let running = 0; let most = 0; const began = [];
  const job = (i) => queue(async () => {
    began.push(i);
    most = Math.max(most, running += 1);
    await new Promise((r) => { setTimeout(r, 5); });
    running -= 1;
    if (i % 2) throw new Error('failed');
    return i;
  });
  const results = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => job(i)));
  assert.equal(most, 3);
  assert.deepEqual(began, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 5);
  assert.equal(await queue(async () => 'free'), 'free');
});

test('Claude gets at most 3 messages at the same time', async () => {
  let running = 0; let most = 0;
  reply = async () => { most = Math.max(most, running += 1); await new Promise((r) => { setTimeout(r, 10); }); running -= 1; return {}; };
  const all = await Promise.all(Array.from({ length: 8 }, () => ask()));
  assert.equal(most, 3);
  assert.equal(all.every((a) => a.call.route === 'claude'), true);
});

// ---- Waiting and trying again, with the real SDK and a fake network ----

test('retry-after: seconds, a date, milliseconds, nothing or nonsense', () => {
  const now = Date.parse('2026-12-19T10:00:00Z');
  const ms = (h) => retryAfterMs(new Headers(h), now);
  assert.equal(ms({ 'retry-after': '30' }), 30_000);
  assert.equal(ms({ 'retry-after': 'Sat, 19 Dec 2026 10:02:00 GMT' }), 2 * MINUTE);
  assert.equal(ms({ 'retry-after': 'Sat, 19 Dec 2026 09:00:00 GMT' }), 0);
  assert.equal(ms({ 'retry-after-ms': '250', 'retry-after': '9' }), 250);
  assert.equal(ms({}), null);
  assert.equal(ms({ 'retry-after': 'soon' }), null);
  assert.equal(retryAfterMs(undefined), null);
});

test('SDK: a short wait is kept and tried again; a long wait or the spending limit is not tried again', async () => {
  const run = async (status, headers, details) => {
    const times = [];
    const client = new Anthropic({ apiKey: 'test-key', maxRetries: 2, logLevel: 'off', fetch: patientFetch(async () => {
      times.push(performance.now());
      return new Response(JSON.stringify({ type: 'error', error: { type: 'x', message: 'no', details } }), { status, headers: { 'content-type': 'application/json', ...headers } });
    }) });
    const err = await client.messages.create({ model: HAIKU, max_tokens: 5, messages: [{ role: 'user', content: 'hi' }] }).catch((e) => e);
    return { err, calls: times.length, wait: times[1] - times[0] };
  };
  const short = await run(429, { 'retry-after': '0.1' });
  assert.equal(short.calls, 3, 'the first call and 2 retries');
  assert.ok(short.wait >= 95, `waited ${short.wait} ms`);
  for (const status of [429, 503]) assert.equal((await run(status, { 'retry-after': '3600' })).calls, 1, 'a customer does not wait for an hour');
  const limit = await run(429, { 'retry-after': '0.1' }, { error_code: 'enforced_spend_limit_reached' });
  assert.deepEqual([limit.calls, limit.err.status, limit.err.errorCode], [1, 429, 'enforced_spend_limit_reached'], 'the error is complete');
});

// ---- API errors ----

const STOPS = [
  ['auth', 401, { type: 'authentication_error', message: 'invalid x-api-key test-key' }],
  ['billing', 400, { message: 'Your credit balance is too low to access the Anthropic API.' }],
  ['billing', 402, { type: 'billing_error' }],
  ['spend_limit', 429, { type: 'rate_limit_error', code: 'enforced_spend_limit_reached' }],
];
const PASSING = [[429, { type: 'rate_limit_error' }], [500], [503], [529, { type: 'overloaded_error' }], [400, { message: 'messages: too long' }], [403, { message: 'not allowed' }], [404]];

test('errors that stop all calls: the message gets a draft, the next ones do not ask Claude', async () => {
  for (const [code, status, details] of STOPS) {
    setClaudeClient(fake());
    asked = [];
    const alerts = [];
    const onAlert = (a) => alerts.push(a);
    bus.on('alert', onAlert);
    reply = apiError(status, details);
    const first = await ask();
    const second = await ask({ text: 'How much is it to stay 10-17 February for 2 people?' });
    bus.off('alert', onAlert);
    assert.deepEqual(asked, [HAIKU], `${code}: only the first message asked Claude`);
    for (const a of [first, second]) {
      assert.deepEqual([a.call.route, a.model, a.needs_human, actionOf(a)], ['fallback', 'offline-rules', true, 'draft']);
      assert.ok(a.reply);
    }
    assert.deepEqual([second.call.errorCode, second.call.ok, second.call.costUsd, second.call.attempts], [code, false, 0, undefined]);
    assert.equal(accountStop().code, code);
    assert.doesNotMatch(JSON.stringify(accountStop()), /test-key/);
    assert.deepEqual(alerts, [{ kind: 'account', code }], 'one alert, not one per message');
    assert.equal((await checkClaude()).ok, false);
    assert.ok(!asked.includes('lookup'), 'the Connections page does not ask either');
  }
  assert.match(accountStop().reason, /spending limit/);
});

test('passing errors: a draft for that one message, and the next message asks Claude again', async () => {
  for (const [status, details] of PASSING) {
    setClaudeClient(fake());
    asked = [];
    reply = apiError(status, details);
    assert.equal(stopCode(reply), null);
    const a = await ask();
    assert.deepEqual([a.call.route, actionOf(a)], ['fallback', 'draft'], String(status));
    reply = {};
    assert.equal((await ask()).call.route, 'claude', String(status));
    assert.equal(accountStop(), null);
  }
});

test('while stopped, one message per 15 minutes tries again; a good answer ends the stop', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-19T10:00:00Z') });
  try {
    reply = apiError(401);
    await ask();
    mock.timers.tick(14 * MINUTE);
    await ask();
    assert.equal(asked.length, 1);
    mock.timers.tick(MINUTE);
    const since = accountStop().since;
    const three = await Promise.all([ask(), ask(), ask()]); // only one of them may try
    assert.equal(asked.length, 2);
    assert.equal(three.every((a) => a.call.route === 'fallback'), true);
    assert.equal(accountStop().since, since, 'still the same problem');
    reply = apiError(529); // another problem during the next try proves nothing about the key
    mock.timers.tick(15 * MINUTE);
    await ask();
    await ask();
    assert.deepEqual([asked.length, accountStop().code], [3, 'auth']);
    reply = {};
    mock.timers.tick(15 * MINUTE);
    assert.equal((await ask()).call.route, 'claude');
    assert.equal(accountStop(), null);
    assert.equal((await ask()).call.route, 'claude');
    assert.equal(asked.length, 5);
  } finally { mock.timers.reset(); }
});

test('a call that began before the stop does not end it', async () => {
  let finish;
  reply = () => (asked.length === 1 ? new Promise((r) => { finish = () => r({}); }) : apiError(401));
  const slow = ask();
  while (!finish) await new Promise(setImmediate);
  await new Promise((r) => { setTimeout(r, 5); });
  await ask();
  finish();
  assert.equal((await slow).call.route, 'claude');
  assert.equal(accountStop()?.code, 'auth');
});

test('429 with retry-after: nobody asks Claude before that time', async () => {
  mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-19T10:00:00Z') });
  try {
    reply = apiError(429, { headers: { 'retry-after': '120' } });
    await ask();
    reply = {};
    mock.timers.tick(119_000);
    const early = await ask();
    assert.deepEqual([early.call.route, early.call.errorCode, actionOf(early)], ['fallback', 'rate_limit_wait', 'draft']);
    assert.equal(accountStop(), null, 'no red banner for this');
    mock.timers.tick(1000);
    assert.equal((await ask()).call.route, 'claude');
    assert.equal(asked.length, 2);
  } finally { mock.timers.reset(); }
});

test('the reason of a backup draft is its own group, whatever words it contains', () => {
  assert.equal(reasonCode('Claude is receiving too many requests right now (rate limit). This is a simple backup answer, please check it. x').code, 'backup');
  assert.equal(reasonCode('Auto-reply rate limit reached for this contact (loop protection).').code, 'rateLimit');
});

// ---- The budget, without a database ----

test('budget: from exactly 80% a warning, from exactly 100% a stop; 0 means no Claude', () => {
  const state = (day, month, s = { dailyAiBudgetUsd: 3, monthlyAiBudgetUsd: 50 }) => { const b = budgetState({ day, month }, s); return [b.stop?.period, b.warning?.period]; };
  assert.deepEqual(state(2.39, 2.39), [undefined, undefined]);
  assert.deepEqual(state(0.8 * 3, 2.4), [undefined, 'day']);
  assert.deepEqual(state(2.99, 2.99), [undefined, 'day']);
  assert.deepEqual(state(3, 3), ['day', undefined]);
  assert.deepEqual(state(0.1, 40), [undefined, 'month']);
  assert.deepEqual(state(3, 50), ['month', undefined], 'the one that lasts longer');
  assert.deepEqual(state(0, 0, { dailyAiBudgetUsd: 0, monthlyAiBudgetUsd: 50 }), ['day', undefined]);
  assert.deepEqual(state(2.5, 2.5, {}), [undefined, 'day'], 'defaults 3 and 50');
});

test('80%: the second model is not asked; unsure answers and complaints wait for a person', async () => {
  const limits = async () => ({ stop: null, second: false });
  assert.deepEqual([actionOf(await ask({ limits })), asked], ['auto_send', [HAIKU]], 'a sure answer works as always');
  for (const unsure of [{ confidence: 0.55 }, { category: 'complaint' }]) {
    asked = [];
    reply = unsure;
    const a = await ask({ limits });
    assert.deepEqual([asked, a.call.route, a.needs_human, actionOf(a)], [[HAIKU], 'claude', true, 'draft']);
    assert.match(a.reason, /paused.*80%/);
  }
  asked = [];
  reply = {};
  const quote = await ask({ limits, text: 'How much is it to stay 10-17 February for 2 people?' });
  assert.deepEqual([asked, quote.call.route, quote.needs_human], [[HAIKU], 'claude', true]);
});

test('100%: no call at all, a local draft, never sent automatically', async () => {
  const limits = async () => ({ stop: { code: 'budget_day', why: 'The AI budget for today is used up.' }, second: false });
  for (const text of ['Is there wifi?', 'How much is it to stay 10-17 February for 2 people?', 'I am very disappointed, I want my money back']) {
    const a = await ask({ limits, text });
    assert.deepEqual([a.call.route, a.call.errorCode, a.call.costUsd, a.needs_human, actionOf(a)], ['fallback', 'budget_day', 0, true, 'draft']);
    assert.match(a.reason, /budget for today is used up/);
  }
  assert.deepEqual(asked, []);
});

test('messages that wait in the queue see that the ones before them used up the budget', async () => {
  let spent = 0;
  const limits = async () => ({ stop: spent >= 1 ? { code: 'budget_day', why: 'used up' } : null, second: true });
  reply = async () => { await new Promise((r) => { setTimeout(r, 5); }); spent += 1; return {}; };
  const all = await Promise.all(Array.from({ length: 6 }, () => ask({ limits })));
  assert.equal(asked.length, 3);
  assert.deepEqual(all.map((a) => a.call.route), ['claude', 'claude', 'claude', 'fallback', 'fallback', 'fallback']);
});

// ---- With a database: from the saved costs to the banner ----

const uri = process.env.MONGODB_URI_TEST?.replace(/(\/[^/?]+)(\?|$)/, '$1-budget$2');
describe('budget with saved calls', { skip: !uri && 'set MONGODB_URI_TEST to run' }, () => {
  let server;
  const alerts = [];
  const statuses = [];
  const onAlert = (a) => alerts.push(a);
  const onStatus = () => statuses.push(1);
  const api = async (method, path, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { method, headers: { 'content-type': 'application/json', 'x-admin-token': 'test-token' }, body: body && JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  };
  const paid = (costUsd, over = {}) => recordAiCall({ route: 'claude', model: HAIKU, channel: 'email', costUsd, ...over });
  const mail = (text, email = 'anna@example.com') => processInbound({ channel: 'email', from: { email }, text });

  before(async () => {
    const { createApp } = await import('../src/app.js');
    await mongoose.connect(uri);
    await mongoose.connection.dropDatabase();
    server = createApp().listen(0);
    bus.on('alert', onAlert);
    bus.on('ai.status', onStatus);
  });
  beforeEach(async () => {
    for (const M of [AiCall, AuditLog, KnowledgeItem, Message, Setting]) await M.deleteMany({});
    await Setting.create({ key: 'global', awayEnabled: false, channelModes: { email: 'auto', whatsapp: 'auto' } });
    await KnowledgeItem.create(knowledge[0]);
    forgetAlerts();
    alerts.length = 0;
    statuses.length = 0;
  });
  after(async () => {
    bus.off('alert', onAlert);
    bus.off('ai.status', onStatus);
    if (!server) return;
    server.close();
    server.closeAllConnections();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  test('spend: today and this month in the business time zone; unknown prices are reported', async () => {
    const at = (iso, costUsd) => ({ route: 'claude', costUsd, createdAt: new Date(iso) });
    await AiCall.create([
      at('2026-11-30T18:00:00Z', 100), // 23:30 on 30 November in Sri Lanka
      at('2026-11-30T19:00:00Z', 10), // 00:30 on 1 December
      at('2026-12-18T18:00:00Z', 5), // yesterday
      at('2026-12-18T19:00:00Z', 1), at('2026-12-19T09:00:00Z', 0.5), // today
      at('2026-12-19T09:00:00Z', null),
    ]);
    const now = new Date('2026-12-19T10:00:00Z');
    assert.deepEqual(await aiSpend({ timeZone: 'Asia/Colombo', now }), { today: '2026-12-19', day: 1.5, month: 16.5, unknown: 1 });
    assert.equal((await aiSpend({ timeZone: 'Asia/Colombo', now: new Date('2026-12-19T18:31:00Z') })).day, 0, 'a new day starts at midnight in Sri Lanka');
    assert.equal((await aiSpend({ timeZone: 'Asia/Colombo', now: new Date('2026-12-31T18:31:00Z') })).month, 0);
  });

  test('from 79% to 100%: alerts once each, then drafts only, then Claude again with a bigger budget', async () => {
    await paid(2.37);
    assert.deepEqual([alerts.length, statuses.length, (await aiLimits()).second], [0, 0, true]);
    await paid(0.05);
    await paid(0.01);
    assert.deepEqual(alerts, [{ kind: 'budget', period: 'day', level: 80 }]);
    assert.equal(statuses.length, 1, 'the banner is told once');
    forgetAlerts(); // a restart
    await paid(0.01);
    assert.equal(alerts.length, 1, 'still the same 80%');
    let s = (await api('GET', '/agent/status')).data;
    assert.deepEqual([s.stop, s.warning.period, s.hasSecond], [null, 'day', true]);
    reply = { confidence: 0.1 };
    assert.equal((await mail('Is there wifi?')).decision.action, 'draft');
    assert.deepEqual(asked, [HAIKU]);

    await paid(0.6);
    assert.deepEqual(alerts.at(-1), { kind: 'budget', period: 'day', level: 100 });
    asked = [];
    reply = {};
    const r = await mail('Is there wifi?');
    assert.deepEqual([r.decision.action, r.reply.status, r.reply.sentBy, r.reply.ai.model, asked], ['draft', 'draft', 'ai_approved', 'offline-rules', []]);
    assert.equal(await Message.countDocuments({ direction: 'outbound', status: 'sent' }), 0);
    const saved = await AiCall.findOne().sort({ _id: -1 }).lean();
    assert.deepEqual([saved.route, saved.errorCode, saved.costUsd, saved.decision], ['fallback', 'budget_day', 0, 'draft']);
    s = (await api('GET', '/agent/status')).data;
    assert.deepEqual([s.stop.kind, s.stop.period, s.stop.budget], ['budget', 'day', 3]);

    statuses.length = 0;
    await api('PUT', '/settings', { dailyAiBudgetUsd: 10 });
    assert.equal(statuses.length, 1, 'the banner goes away at once');
    assert.deepEqual([(await aiStatus()).stop, (await aiStatus()).warning], [null, null]);
    const again = await mail('Is there wifi?');
    assert.deepEqual([again.decision.action, again.analysis.call.route, asked], ['auto_send', 'claude', [HAIKU]]);
  });

  test('the month stops too, also for Try it, the Simulator and the ideas', async () => {
    await api('PUT', '/settings', { monthlyAiBudgetUsd: 1, dailyAiBudgetUsd: 100 });
    await paid(1);
    const s = (await api('GET', '/agent/status')).data;
    assert.equal(s.stop.period, 'month');
    const tried = (await api('POST', '/agent/try', { text: 'Is there wifi?' })).data;
    assert.deepEqual([tried.analysis.call.route, tried.decision.action], ['fallback', 'draft']);
    const ideas = await api('POST', '/brain/ideas/ask', {});
    assert.equal(ideas.status, 409);
    assert.match(ideas.data.error, /budget for this month is used up/);
    assert.deepEqual(asked, []);
  });

  test('80%: the ideas use the first model', async () => {
    await paid(2.5);
    await api('POST', '/brain/ideas/ask', {});
    assert.deepEqual(asked, [HAIKU]);
  });

  test('the banner shows why the account stopped, and one good answer removes it', async () => {
    mock.timers.enable({ apis: ['Date'], now: Date.now() });
    try {
      reply = apiError(400, { message: 'Your credit balance is too low to access the Anthropic API.' });
      await mail('Is there wifi?');
      const s = (await api('GET', '/agent/status')).data;
      assert.deepEqual([s.stop.kind, s.stop.code, s.stop.detail], ['account', 'billing', 'Your credit balance is too low to access the Anthropic API.']);
      assert.equal(new Date(s.stop.nextProbeAt) - new Date(s.stop.since), 15 * MINUTE);
      assert.equal((await api('POST', '/brain/ideas/ask', {})).status, 409);
      assert.equal(asked.length, 1);
      mock.timers.tick(15 * MINUTE);
      reply = {};
      assert.equal((await mail('Is there wifi?', 'ben@example.com')).analysis.call.route, 'claude');
      assert.equal((await api('GET', '/agent/status')).data.stop, null);
    } finally { mock.timers.reset(); }
  });

  test('settings: both budgets, what was used, and no negative budget; no banner without a Claude key', async () => {
    await paid(0.25);
    const s = (await api('GET', '/settings')).data;
    assert.deepEqual([s.dailyAiBudgetUsd, s.monthlyAiBudgetUsd], [3, 50]);
    assert.deepEqual(s.system.budget.periods.map((p) => [p.period, p.usd]), [['month', 0.25], ['day', 0.25]]);
    assert.equal((await api('PUT', '/settings', { dailyAiBudgetUsd: -1 })).status, 400);
    await api('PUT', '/settings', { dailyAiBudgetUsd: 0 });
    assert.equal((await aiStatus()).stop.period, 'day');
    config.claude.apiKey = '';
    assert.deepEqual([(await aiStatus()).stop, (await aiStatus()).demo], [null, true]);
  });
});
