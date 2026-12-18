/** Measuring the AI: tokens, cost, time and route of every decision. Uses a fake client: never calls the real Claude. */
import { test, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import Anthropic from '@anthropic-ai/sdk';
import mongoose from 'mongoose';

process.env.ADMIN_TOKEN = 'test-token';
process.env.NODE_ENV = 'test';
const { config, loadPrices } = await import('../src/config.js');
const { errorCodeOf, readUsage, recordAiCall } = await import('../src/services/aiCalls.js');
const { analyzeMessage, setClaudeClient } = await import('../src/services/ai.js');
const { askForIdeas } = await import('../src/services/ideas.js');
const { computeBrain } = await import('../src/services/brain.js');
const { computePerformance } = await import('../src/services/training.js');
const { AiCall, KnowledgeItem, Message, Setting } = await import('../src/models/index.js');

const near = (actual, expected, why) => assert.ok(Math.abs(actual - expected) < 1e-9, `${why ?? 'cost'}: ${actual}, expected ${expected}`);
const good = { category: 'faq', urgency: 'normal', sentiment: 'neutral', language: 'en', confidence: 0.95, needs_human: false, reason: 'From the knowledge base.', reply: 'Dear Anna,\n\nYes.', task_title: null };
const usage = { input_tokens: 400, output_tokens: 300, cache_read_input_tokens: 10_000, cache_creation_input_tokens: 0 };
const message = (over = {}) => ({ stop_reason: 'end_turn', model: 'claude-opus-5-5', usage, content: [{ type: 'text', text: JSON.stringify(good) }], ...over });
const apiError = (status, type, details) => Anthropic.APIError.generate(status, { type: 'error', error: { type, message: 'secret customer words', details } }, 'x', new Headers());
const answer = (result) => setClaudeClient({ beta: { messages: { create: async () => { if (result instanceof Error) throw result; return result; } } } });
const ask = () => analyzeMessage({ channel: 'email', contact: { name: 'Anna' }, text: 'Is there wifi?', settings: { tone: 'Friendly' }, knowledge: [{ title: 'Wi-Fi', tags: ['wifi'], content: 'Yes, free Wi-Fi.' }], businessName: 'Surf School' });

const real = { warn: console.warn, model: config.claude.model, escalateModel: config.claude.escalateModel };
let warned;
beforeEach(() => { config.claude.apiKey = 'test-key'; Object.assign(config.claude, { model: 'claude-opus-5-5', escalateModel: '' }); warned = []; console.warn = (text) => warned.push(String(text)); });

// ---- Cost ----

test('cost: every kind of token has its own price', () => {
  // Opus 5.5: $4 input, $20 output, $0.20 cache read, $5 / $8 cache write (5 minutes / 1 hour) per million
  near(readUsage({ model: 'claude-opus-5-5', usage }).costUsd, (400 * 4 + 300 * 20 + 10_000 * 0.2) / 1e6);
  const write = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 1000 };
  near(readUsage({ model: 'claude-opus-5-5', usage: write }).costUsd, 0.005, '5 minutes');
  near(readUsage({ model: 'claude-opus-5-5', usage: { ...write, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 1000 } } }).costUsd, 0.008, '1 hour');
});

test('cost: Haiku 5.5 uses its higher price only above 100,000 prompt tokens', () => {
  const haiku = (input, cached) => readUsage({ model: 'claude-haiku-5-5', usage: { input_tokens: input, output_tokens: 0, cache_read_input_tokens: cached } }).costUsd;
  near(haiku(100_000, 0), 0.01);
  near(haiku(1000, 100_000), (1000 * 0.5 + 100_000 * 0.05) / 1e6, 'cached tokens count towards the length');
});

test('cost: when a backup model answered, every attempt is counted at its own price', () => {
  const r = readUsage({
    model: 'claude-opus-4-8',
    usage: { input_tokens: 100, output_tokens: 50, iterations: [
      { type: 'message', model: 'claude-opus-5-5', input_tokens: 100, output_tokens: 10 },
      { type: 'fallback_message', model: 'claude-opus-4-8', input_tokens: 100, output_tokens: 50 },
    ] },
  });
  assert.equal(r.inputTokens, 200);
  assert.equal(r.outputTokens, 60);
  near(r.costUsd, (100 * 4 + 10 * 20 + 100 * 5 + 50 * 25) / 1e6);
});

test('cost: a model without a price is unknown (null), not free, and is reported once', () => {
  const r = readUsage({ model: 'claude-new-9', usage });
  assert.equal(r.costUsd, null);
  assert.equal(r.inputTokens, 400);
  readUsage({ model: 'claude-new-9', usage });
  assert.equal(warned.filter((w) => w.includes('claude-new-9')).length, 1);
});

test('prices: CLAUDE_PRICES changes only what it names; mistakes are ignored', () => {
  const p = loadPrices('{"claude-opus-5-5":{"input":3},"my-model":{"input":1,"output":2,"cacheWrite5m":1,"cacheWrite1h":1,"cacheRead":0},"half":{"input":1}}');
  assert.equal(p['claude-opus-5-5'].input, 3);
  assert.equal(p['claude-opus-5-5'].output, 20);
  assert.equal(p['my-model'].output, 2);
  assert.equal(p.half, undefined, 'an incomplete new model is not used');
  assert.equal(loadPrices('{"claude-haiku-5-5":{"long":{"input":9}}}')['claude-haiku-5-5'].long.output, 2.5);
  assert.equal(loadPrices('{"claude-opus-5-5":{"input":"cheap"}}')['claude-opus-5-5'].input, 4);
  for (const bad of ['{oops', '[1]', 'null']) assert.deepEqual(loadPrices(bad), loadPrices());
  for (const price of Object.values(loadPrices())) for (const v of Object.values(price)) assert.ok(v.over || v > 0);
});

// ---- What each call reports ----

test('Claude: a good answer reports its route, tokens, time and stop reason', async () => {
  answer(message());
  const { call } = await ask();
  assert.deepEqual({ ...call, latencyMs: 0, costUsd: 0 }, {
    route: 'claude', model: 'claude-opus-5-5', ok: true, errorCode: undefined, stopReason: 'end_turn', latencyMs: 0, costUsd: 0,
    inputTokens: 400, outputTokens: 300, cacheReadTokens: 10_000, cacheWriteTokens: 0,
  });
  assert.ok(Number.isInteger(call.latencyMs));
  near(call.costUsd, 0.0096);
});

test('Claude: a declined, cut off or unreadable answer is paid for, so it is counted', async () => {
  for (const [over, code, stop] of [
    [{ stop_reason: 'refusal', content: [] }, 'refusal', 'refusal'],
    [{ stop_reason: 'max_tokens' }, 'max_tokens', 'max_tokens'],
    [{ content: [{ type: 'text', text: '{"cat' }] }, 'unreadable_answer', 'end_turn'],
  ]) {
    answer(message(over));
    const { call } = await ask();
    assert.deepEqual([call.route, call.ok, call.errorCode, call.stopReason], ['fallback', false, code, stop]);
    near(call.costUsd, 0.0096, code);
  }
});

test('Claude: an API error reports a short code, no cost and never the text of the error', async () => {
  for (const [err, code] of [
    [apiError(429, 'rate_limit_error'), 'rate_limit_error'],
    [apiError(429, 'rate_limit_error', { error_code: 'enforced_spend_limit_reached' }), 'enforced_spend_limit_reached'],
    [apiError(401, 'authentication_error'), 'authentication_error'],
    [new Anthropic.APIConnectionError({ message: 'offline' }), errorCodeOf(new Anthropic.APIConnectionError({ message: 'offline' }))],
  ]) {
    answer(err);
    const { call, reply } = await ask();
    assert.deepEqual([call.route, call.model, call.ok, call.errorCode, call.costUsd], ['fallback', 'claude-opus-5-5', false, code, 0]);
    assert.ok(Number.isInteger(call.latencyMs));
    assert.doesNotMatch(JSON.stringify(call), /secret/);
    assert.ok(reply, 'the customer still gets a draft');
  }
});

test('no Claude key: the local brain answers for free', async () => {
  config.claude.apiKey = '';
  const { call } = await ask();
  assert.deepEqual([call.route, call.model, call.ok, call.costUsd, call.inputTokens], ['local', 'offline-rules', true, 0, 0]);
});

test('ideas: good, declined and failed requests are all measured', async () => {
  const now = new Date();
  const input = { brain: computeBrain({ knowledge: [], examples: [], now, days: 30 }), performance: computePerformance({ messages: [], now }) };
  const calls = [];
  const run = (result) => { answer(result); return askForIdeas(input, { onCall: (c) => calls.push(c) }).catch(() => {}); };
  await run(message({ content: [{ type: 'text', text: '{"ideas":[]}' }] }));
  await run(message({ stop_reason: 'refusal', content: [] }));
  await run(message({ content: [{ type: 'text', text: '{"ideas":' }] }));
  await run(apiError(529, 'overloaded_error'));
  assert.deepEqual(calls.map((c) => c.errorCode), [undefined, 'refusal', 'unreadable_answer', 'overloaded_error']);
  near(calls[0].costUsd, 0.0096);
  assert.equal(calls[3].costUsd, 0);
});

test('ideas: the stronger model writes them, without a backup model when it has none', async () => {
  const now = new Date();
  const input = { brain: computeBrain({ knowledge: [], examples: [], now, days: 30 }), performance: computePerformance({ messages: [], now }) };
  const sent = [];
  setClaudeClient({ beta: { messages: { create: async (body) => { sent.push(body); return message({ content: [{ type: 'text', text: '{"ideas":[]}' }] }); } } } });
  for (const second of ['claude-sonnet-5-5', '']) {
    Object.assign(config.claude, { model: 'claude-haiku-5-5', escalateModel: second });
    await askForIdeas(input).catch(() => {});
  }
  assert.deepEqual(sent.map((b) => [b.model, b.fallbacks, b.max_tokens]), [['claude-sonnet-5-5', 'default', 16000], ['claude-haiku-5-5', undefined, 16000]]);
});

test('AiCall has no field that could hold the text of a message', () => {
  assert.deepEqual(Object.keys(AiCall.schema.paths).sort(), [
    '__v', '_id', 'attempts', 'cacheReadTokens', 'cacheWriteTokens', 'category', 'channel', 'confidence', 'conversation', 'costUsd', 'createdAt', 'decision',
    'errorCode', 'inputTokens', 'language', 'latencyMs', 'message', 'model', 'ok', 'outputTokens', 'route', 'shadow', 'source', 'stopReason', 'trace', 'updatedAt',
  ]);
  assert.deepEqual(Object.keys(AiCall.schema.path('shadow').schema.paths).sort(), ['agreed', 'category', 'language', 'sameCategory', 'sameSource', 'source']);
  // What is in it is checked with real records in decision.test.js
  assert.deepEqual(Object.keys(AiCall.schema.path('trace').schema.paths).sort(), ['messages', 'own', 'steps', 'used']);
  assert.deepEqual(Object.keys(AiCall.schema.path('attempts').schema.paths).sort(), [
    'cacheReadTokens', 'cacheWriteTokens', 'costUsd', 'errorCode', 'inputTokens', 'latencyMs', 'model', 'ok', 'outputTokens', 'stopReason',
  ]);
});

// ---- Saved and shown live, against its own throw-away database (test files run at the same time) ----
const uri = process.env.MONGODB_URI_TEST?.replace(/(\/[^/?]+)(\?|$)/, '$1-calls$2');
const skip = !uri && 'set MONGODB_URI_TEST to run';
let server;
let base;
const post = async (path, body) => (await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-token': 'test-token' }, body: JSON.stringify(body) })).json();

before(async () => {
  if (skip) return;
  const { createApp } = await import('../src/app.js');
  await mongoose.connect(uri);
  await mongoose.connection.dropDatabase();
  await KnowledgeItem.create({ title: 'Opening hours', tags: ['hours'], content: 'Open 9am to 6pm.' });
  await Setting.create({ key: 'global' });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});
after(async () => {
  console.warn = real.warn;
  config.claude.apiKey = '';
  Object.assign(config.claude, { model: real.model, escalateModel: real.escalateModel });
  setClaudeClient(undefined);
  if (skip) return;
  server.close();
  server.closeAllConnections();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('one record per message, marked as real, simulator or "try it"', { skip }, async () => {
  const { processInbound } = await import('../src/services/pipeline.js');
  answer(message());
  await processInbound({ channel: 'whatsapp', from: { phone: '94770000001' }, text: 'A very private question', externalId: 'w1' });
  await processInbound({ channel: 'whatsapp', from: { phone: '94770000001' }, text: 'A very private question', externalId: 'w1' }); // webhook retry
  const sim = await post('/simulate', { channel: 'email', email: 'a@example.com', text: 'A very private question' });
  await post('/agent/try', { channel: 'email', text: 'A very private question' });

  const calls = await AiCall.find().sort({ createdAt: 1 }).lean();
  assert.deepEqual(calls.map((c) => c.source), ['inbound', 'test', 'try']);
  const [first, second, third] = calls;
  const inbound = await Message.findOne({ externalId: 'w1' });
  assert.deepEqual([String(first.message), String(first.conversation)], [String(inbound._id), String(inbound.conversation)]);
  assert.deepEqual([first.channel, first.route, first.category, first.language, first.confidence, first.decision], ['whatsapp', 'claude', 'faq', 'en', 0.95, 'draft']);
  near(first.costUsd, 0.0096);
  assert.equal(String(second.conversation), sim.conversationId);
  assert.equal(third.conversation, undefined);
  assert.doesNotMatch(JSON.stringify(calls), /private|Dear Anna/);
});

test('two models: both calls are saved with the decision; one call saves no list', { skip }, async () => {
  const { processInbound } = await import('../src/services/pipeline.js');
  Object.assign(config.claude, { model: 'claude-haiku-5-5', escalateModel: 'claude-sonnet-5-5' });
  setClaudeClient({ beta: { messages: { create: async (body) => message({ model: body.model, content: [{ type: 'text', text: JSON.stringify({ ...good, confidence: body.model.includes('haiku') ? 0.3 : 0.9 }) }] }) } } });
  const last = async (email) => {
    await processInbound({ channel: 'email', from: { email }, text: 'Is there wifi?' });
    return AiCall.findOne().sort({ createdAt: -1 }).lean();
  };
  const two = await last('two@example.com');
  assert.deepEqual([two.route, two.model, two.inputTokens, two.confidence], ['claude_escalated', 'claude-sonnet-5-5', 800, 0.9]);
  assert.deepEqual(two.attempts.map((x) => [x.model, x.inputTokens, x.cacheReadTokens]), [['claude-haiku-5-5', 400, 10_000], ['claude-sonnet-5-5', 400, 10_000]]);
  await Setting.updateOne({ key: 'global' }, { escalateBelowConfidence: 0.2 });
  const one = await last('one@example.com');
  await Setting.updateOne({ key: 'global' }, { escalateBelowConfidence: 0.6 });
  assert.deepEqual([one.route, one.model, one.attempts], ['claude', 'claude-haiku-5-5', undefined]);
});

test('settings: the limit for the second model can be changed, and only to 0-100%', { skip }, async () => {
  Object.assign(config.claude, { model: 'claude-haiku-5-5', escalateModel: 'claude-sonnet-5-5' });
  const call = async (method, body) => (await fetch(`${base}/settings`, { method, headers: { 'content-type': 'application/json', 'x-admin-token': 'test-token' }, body: body && JSON.stringify(body) }));
  const s = await (await call('GET')).json();
  assert.deepEqual([s.escalateBelowConfidence, s.system.model, s.system.escalateModel], [0.6, 'claude-haiku-5-5', 'claude-sonnet-5-5']);
  assert.equal((await (await call('PUT', { escalateBelowConfidence: 0.7 })).json()).escalateBelowConfidence, 0.7);
  assert.equal((await call('PUT', { escalateBelowConfidence: 1.2 })).status, 400);
  await call('PUT', { escalateBelowConfidence: 0.6 });
});

test('live updates: the dashboard is told about each call', { skip }, async () => {
  answer(message());
  const stop = new AbortController();
  const stream = await fetch(`${base}/events?token=test-token`, { signal: stop.signal });
  const reader = stream.body.getReader();
  await recordAiCall({ route: 'claude', model: 'claude-opus-5-5', channel: 'email', costUsd: 0.01, source: 'inbound' });
  const text = new TextDecoder().decode((await reader.read()).value);
  stop.abort();
  assert.match(text, /^event: ai\.call\ndata: \{.*"route":"claude".*\}\n\n$/);
});

test('when a call cannot be recorded, the customer is still answered', { skip }, async () => {
  const { processInbound } = await import('../src/services/pipeline.js');
  answer(message());
  const create = AiCall.create;
  AiCall.create = async () => { throw new Error('disk full'); };
  try {
    const r = await processInbound({ channel: 'email', from: { email: 'b@example.com' }, text: 'Is there wifi?' });
    assert.equal(r.reply.body, good.reply);
  } finally { AiCall.create = create; }
  assert.ok(warned.some((w) => w.includes('could not be recorded')));
});
