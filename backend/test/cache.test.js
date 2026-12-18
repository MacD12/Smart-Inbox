/** Prompt cache: the cached text never changes by itself, and the numbers say honestly whether it pays. Fake client only. */
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

process.env.ADMIN_TOKEN = 'test-token';
process.env.NODE_ENV = 'test';
const { config } = await import('../src/config.js');
const { analyzeMessage, cacheControl, setClaudeClient } = await import('../src/services/ai.js');
const { costWithoutCache, readUsage } = await import('../src/services/aiCalls.js');
const { computeCache, neededRate, MIN_CALLS } = await import('../src/services/cacheStats.js');
const { AiCall, Setting } = await import('../src/models/index.js');

const HAIKU = 'claude-haiku-5-5';
const SONNET = 'claude-sonnet-5-5';
const real = { model: config.claude.model, escalateModel: config.claude.escalateModel };
const near = (actual, expected, why) => assert.ok(Math.abs(actual - expected) < 1e-9, `${why ?? 'number'}: ${actual}, expected ${expected}`);
beforeEach(() => Object.assign(config.claude, { apiKey: 'test-key', model: HAIKU, escalateModel: SONNET }));

// ---- The request ----

const good = { category: 'faq', urgency: 'normal', sentiment: 'neutral', language: 'en', confidence: 0.95, needs_human: false, reason: 'x', reply: 'Yes.', task_title: null };
const knowledge = [
  { _id: 'b', title: 'Is there Wi-Fi?', content: 'Yes, in every room.' },
  { _id: 'a', title: 'Is there Wi-Fi?', content: 'Free and fast.' }, // same title on purpose
  { _id: 'c', title: 'Discounts', content: 'Our team will confirm.', handoff: true },
  { _id: 'd', title: 'චෙක් ඉන්', content: 'පස්වරු 2 සිට.' },
];
const prices = [{ id: 'relax', name: 'SURF RELAX', kind: 'per-night', rate: 55, unit: 'per night', minNights: 3, level: 'Beginner & Intermediate', includes: [] }];
/** Build the request for one message and return what would have been sent to each model. */
const requests = async (over = {}, confidence = 0.95) => {
  const sent = [];
  setClaudeClient({ beta: { messages: { create: async (body) => {
    sent.push(body);
    return { stop_reason: 'end_turn', model: body.model, usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: JSON.stringify({ ...good, confidence }) }] };
  } } } });
  await analyzeMessage({ channel: 'email', contact: { name: 'Anna' }, text: 'Is there wifi?', settings: { tone: 'Friendly' }, knowledge, prices, businessName: 'Surf School', now: new Date('2026-12-19T08:00:00Z'), ...over });
  return sent;
};

test('the cached text is byte for byte the same for two very different messages', async () => {
  const [first] = await requests();
  const [second] = await requests({
    channel: 'whatsapp', contact: { name: 'Nimal', company: 'ACME', language: 'si' }, text: 'Can I bring my dog?', now: new Date('2027-03-02T23:59:00Z'),
    history: [{ direction: 'inbound', body: 'Hello' }, { direction: 'outbound', body: 'Hi Nimal' }],
    examples: [{ example: { _id: 'e1', customerMessage: 'Dogs?', idealReply: 'Sorry, no dogs.' }, score: 0.9 }],
    knowledge: [knowledge[2], knowledge[1], knowledge[3], knowledge[0]], // the database may return any order
  });
  assert.ok(Buffer.from(JSON.stringify(first.system[0])).equals(Buffer.from(JSON.stringify(second.system[0]))));
  // Everything that changes comes after it.
  assert.equal(first.system.length, 1);
  assert.match(second.system[1].text, /Sorry, no dogs/);
  assert.doesNotMatch(second.system[0].text, /dog|Nimal|ACME|2026|2027|March/);
  // What is sent beside it is the same too: another schema or effort would also throw the cache away.
  assert.deepEqual(first.output_config, second.output_config);
});

test('the quote comes after the cached text, and both models get the same text', async () => {
  const [plain] = await requests();
  const [quote] = await requests({ text: 'How much is it to stay 10-17 February for 2 people?' });
  assert.equal(quote.model, SONNET);
  assert.equal(quote.system[0].text, plain.system[0].text);
  assert.match(quote.system.at(-1).text, /SURF RELAX/);
  for (const block of [...plain.system, ...quote.system].slice(1)) if (block.text !== plain.system[0].text) assert.equal(block.cache_control, undefined, 'only the knowledge base is cached');
});

test('the cached text changes when the team changes something it contains', async () => {
  const [a] = await requests();
  const [b] = await requests({ knowledge: knowledge.map((k) => (k._id === 'c' ? { ...k, handoff: false } : k)) });
  assert.notEqual(a.system[0].text, b.system[0].text);
});

test('cache time: 1 hour by default, 5 minutes when chosen; the second model only when switched on', async () => {
  const hour = { type: 'ephemeral', ttl: '1h' };
  assert.deepEqual(cacheControl(HAIKU), hour);
  assert.deepEqual(cacheControl(HAIKU, { cacheTtl: '1h' }), hour);
  assert.deepEqual(cacheControl(HAIKU, { cacheTtl: '5m' }), { type: 'ephemeral' });
  assert.equal(cacheControl(SONNET, { cacheTtl: '1h' }), undefined);
  assert.deepEqual(cacheControl(SONNET, { cacheTtl: '1h', cacheEscalateModel: true }), hour);

  const off = await requests({}, 0.1);
  assert.deepEqual(off.map((r) => [r.model, r.system[0].cache_control]), [[HAIKU, hour], [SONNET, undefined]]);
  const on = await requests({ settings: { tone: 'Friendly', cacheTtl: '5m', cacheEscalateModel: true } }, 0.1);
  assert.deepEqual(on.map((r) => r.system[0].cache_control), [{ type: 'ephemeral' }, { type: 'ephemeral' }]);
  assert.equal(on[0].system[0].text, on[1].system[0].text);
});

// ---- The numbers ----

const claude = { model: HAIKU, escalateModel: SONNET, prices: config.claude.prices };
const NOW = new Date('2026-12-19T12:00:00Z');
/** A saved call: "cache" is none | write | read of 10,000 tokens, plus 500 tokens of the message itself. */
const call = (minutesAgo, model, cache = 'none', over = {}) => {
  const usage = { output_tokens: 100, input_tokens: cache === 'none' ? 10_500 : 500,
    ...(cache === 'read' && { cache_read_input_tokens: 10_000 }),
    ...(cache === 'write' && { cache_creation_input_tokens: 10_000, cache_creation: { ephemeral_1h_input_tokens: 10_000 } }) };
  return { model, createdAt: new Date(NOW.getTime() - minutesAgo * 60_000), ...readUsage({ usage }, model), ...over };
};
const compute = (calls, settings = {}, over = {}) => computeCache({ calls, settings, days: 7, now: NOW, claude, ...over });

test('how many calls must find the cache before it pays', () => {
  near(neededRate(claude.prices[HAIKU], '1h'), 0.1 / 0.19);
  near(neededRate(claude.prices[SONNET], '1h'), 2 / 3.9);
  near(neededRate(claude.prices[SONNET], '5m'), 0.5 / 2.4);
  assert.equal(neededRate(undefined, '1h'), null);
  // Check the formula against real costs: exactly at that share, caching costs the same as not caching.
  const price = claude.prices[SONNET];
  const h = neededRate(price, '1h');
  near(h * price.cacheRead + (1 - h) * price.cacheWrite1h, price.input);
});

test('hit rate: tokens from the cache / all input tokens, per day in the business time zone; no calls is not 0%', () => {
  const c = compute([
    call(60, HAIKU, 'write'), call(30, HAIKU, 'read'),
    call(17 * 60, HAIKU, 'none'), // 19:00 UTC yesterday = 00:30 today in Sri Lanka
    { ...call(10, HAIKU), inputTokens: 0, outputTokens: 0, costUsd: 0 }, // an API error read nothing
  ], {}, { timeZone: 'Asia/Colombo' });
  assert.equal(c.daily.length, 7);
  const today = c.daily.at(-1);
  assert.deepEqual([today.date, today.calls, today.read, today.input], ['2026-12-19', 3, 10_000, 31_500]);
  near(today.hitRate, 10_000 / 31_500);
  assert.deepEqual([c.daily[5].calls, c.daily[5].hitRate], [0, null]);
  assert.equal(c.calls, 3);
  near(c.hitRate, 10_000 / 31_500);
});

test('money saved = the same tokens at the normal price, minus what was really paid', () => {
  near(costWithoutCache(call(0, SONNET, 'read')), (10_500 * 2 + 100 * 10) / 1e6);
  near(compute([call(5, SONNET, 'read')]).savedUsd, 10_000 * (2 - 0.1) / 1e6);
  near(compute([call(5, SONNET, 'write')]).savedUsd, 10_000 * (2 - 4) / 1e6, 'writing costs extra');
  near(compute([call(5, SONNET)]).savedUsd, 0);
  near(compute([call(5, 'claude-unknown', 'read')]).savedUsd, 0, 'a model without a price counts as nothing, not as NaN');
});

test('a decision that asked two models counts for both of them', () => {
  const one = call(5, HAIKU, 'read');
  const two = call(5, SONNET, 'none');
  const c = compute([{ model: SONNET, createdAt: one.createdAt, inputTokens: 11_000, outputTokens: 200, cacheReadTokens: 10_000, cacheWriteTokens: 0, costUsd: 1, attempts: [one, two] }]);
  assert.deepEqual(c.models.map((m) => [m.model, m.role, m.on, m.calls]), [[HAIKU, 'main', true, 1], [SONNET, 'second', false, 1]]);
  near(c.models[0].hitRate, 10_000 / 10_500);
  assert.equal(c.models[1].hitRate, 0);
});

test('with the cache off, the time between the calls says whether it would pay', () => {
  const every = (minutes, n = MIN_CALLS) => Array.from({ length: n }, (_, i) => call(i * minutes, SONNET));
  const second = (calls, settings) => compute(calls, settings).models.find((m) => m.model === SONNET);
  assert.equal(second(every(50)).verdict, 'pays');
  near(second(every(50)).soonRate, (MIN_CALLS - 1) / MIN_CALLS, 'the first call never finds a cache');
  assert.equal(second(every(61)).verdict, 'costs');
  assert.equal(second(every(50), { cacheTtl: '5m' }).verdict, 'costs');
  assert.equal(second(every(4), { cacheTtl: '5m' }).verdict, 'pays');
  assert.equal(second(every(1, MIN_CALLS - 1)).verdict, 'few');
  assert.deepEqual([second([]).verdict, second([]).soonRate, second([]).hitRate], ['few', null, null]);
});

test('with the cache on, the real costs decide', () => {
  // The calls came quickly, but the cache was written each time (for example after many knowledge changes).
  const calls = Array.from({ length: MIN_CALLS }, (_, i) => call(i, SONNET, 'write'));
  const second = compute(calls, { cacheEscalateModel: true }).models[1];
  assert.deepEqual([second.on, second.verdict], [true, 'costs']);
  assert.equal(compute(calls.map((c, i) => (i % 3 ? call(i, SONNET, 'read') : c))).models[1].verdict, 'pays');
});

// ---- The API, against its own throw-away database ----
const uri = process.env.MONGODB_URI_TEST?.replace(/(\/[^/?]+)(\?|$)/, '$1-cache$2');
const skip = !uri && 'set MONGODB_URI_TEST to run';
let server;
before(async () => {
  if (skip) return;
  const { createApp } = await import('../src/app.js');
  await mongoose.connect(uri);
  await mongoose.connection.dropDatabase();
  await Setting.create({ key: 'global' });
  server = createApp().listen(0);
});
after(async () => {
  Object.assign(config.claude, { apiKey: '', ...real });
  setClaudeClient(undefined);
  if (skip) return;
  server.close();
  server.closeAllConnections();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('API: cache numbers without the ideas, and the two settings', { skip }, async () => {
  const api = async (method, path, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { method, headers: { 'content-type': 'application/json', 'x-admin-token': 'test-token' }, body: body && JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  };
  const now = Date.now();
  const row = (over) => ({ ...call(0, HAIKU, 'read'), route: 'claude', source: 'inbound', createdAt: new Date(now - 60_000), ...over });
  await AiCall.create([row(), row({ source: 'ideas' }), row({ createdAt: new Date(now - 20 * 864e5) })]);
  const week = (await api('GET', '/agent/cache?days=7')).data;
  assert.deepEqual([week.calls, week.ttl, week.daily.length, week.models[1].on], [1, '1h', 7, false]);
  near(week.hitRate, 10_000 / 10_500);
  assert.equal((await api('GET', '/agent/cache?days=30')).data.calls, 2);

  const settings = (await api('GET', '/settings')).data;
  assert.deepEqual([settings.cacheTtl, settings.cacheEscalateModel], ['1h', false]);
  await api('PUT', '/settings', { cacheTtl: '5m', cacheEscalateModel: true });
  const after5m = (await api('GET', '/agent/cache')).data;
  assert.deepEqual([after5m.ttl, after5m.days, after5m.models[1].on], ['5m', 30, true]);
  assert.equal((await api('PUT', '/settings', { cacheTtl: '2h' })).status, 400);
});
