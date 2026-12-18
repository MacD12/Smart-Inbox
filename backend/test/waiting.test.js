/**
 * Skipped messages and the WhatsApp quiet period, from webhook to reply. Needs MONGODB_URI_TEST (own database).
 * Claude is a fake client that counts its calls: the real one is never called.
 */
import { test, before, beforeEach, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const uri = process.env.MONGODB_URI_TEST?.replace(/(\/[^/?]+)(\?|$)/, '$1-waiting$2');
process.env.ADMIN_TOKEN = 'test-token';
process.env.NODE_ENV = 'test';
const { config } = await import('../src/config.js');
const { setClaudeClient } = await import('../src/services/ai.js');
const { flush, quietPeriod, startDebounce, stopDebounce, waitUntil } = await import('../src/services/debounce.js');
const { processInbound, receiveInbound } = await import('../src/services/pipeline.js');
const { AiCall, AuditLog, Contact, Conversation, KnowledgeItem, Message, Setting, Task } = await import('../src/models/index.js');

const answerOf = (over = {}) => ({ category: 'faq', urgency: 'normal', sentiment: 'neutral', language: 'en', confidence: 0.95, needs_human: false, reason: 'x', reply: 'We are open 9 to 6.', task_title: null, ...over });
let asked; // the customer text of every call to the fake Claude
let running;
let most; // most calls at the same time
let delay;
const PHONE = '94770000001';
const wa = (text, id, over = {}) => ({ channel: 'whatsapp', from: { phone: PHONE, name: 'Nimal' }, text, externalId: id, externalThreadId: PHONE, ...over });
const mail = (text, over = {}) => ({ channel: 'email', from: { email: 'anna@example.com' }, text, externalThreadId: 't1', ...over });
const until = async (fn, what = 'it') => {
  const end = Date.now() + 5000;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};
const pending = () => Message.countDocuments({ pendingUntil: { $ne: null } });
const answered = (n) => until(async () => (await AiCall.countDocuments()) === n && !(await pending()) && !(await Conversation.exists({ answeringUntil: { $ne: null } })), `${n} answered`);

describe('skipping and waiting', { skip: !uri && 'set MONGODB_URI_TEST to run' }, () => {
  test('the lock of a chat is renewed while its answer takes long, and opened after it', async () => {
    const usual = config.lockRenewMs;
    config.lockRenewMs = 20;
    delay = 400;
    try {
      await processInbound(wa('Are you open?', 'lock1'));
      const lock = async () => (await Conversation.findOne().lean()).answeringUntil?.getTime();
      const first = await until(lock, 'the lock');
      await until(async () => (await lock()) > first, 'a renewed lock');
      await answered(1);
      assert.equal(asked.length, 1);
      assert.equal(await lock(), undefined);
    } finally { config.lockRenewMs = usual; }
  });

  const error = console.error;
  before(async () => {
    console.error = () => {};
    await mongoose.connect(uri);
    await mongoose.connection.dropDatabase();
    await Message.init();
  });
  beforeEach(async () => {
    stopDebounce();
    for (const M of [AiCall, AuditLog, Contact, Conversation, KnowledgeItem, Message, Setting, Task]) await M.deleteMany({});
    await Setting.create({ key: 'global', whatsappDebounceSeconds: 0.3, awayEnabled: false, channelModes: { email: 'auto', whatsapp: 'auto' } });
    config.claude.apiKey = 'test-key';
    config.debounceInTests = true;
    [asked, running, most, delay] = [[], 0, 0, 0];
    setClaudeClient({ beta: { messages: { create: async (body) => {
      asked.push(body.messages[0].content.match(/<customer_message>\n([\s\S]*)\n<\/customer_message>/)[1]);
      most = Math.max(most, running += 1);
      await new Promise((r) => setTimeout(r, delay));
      running -= 1;
      return { stop_reason: 'end_turn', model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: 'text', text: JSON.stringify(answerOf()) }] };
    } } } });
  });
  after(async () => {
    console.error = error;
    stopDebounce();
    config.claude.apiKey = '';
    config.debounceInTests = false;
    setClaudeClient(undefined);
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  // ---- Skipped ----

  test('blocked contact: saved and tagged, no AI call', async () => {
    await Contact.create({ phone: PHONE, blocked: true });
    const r = await processInbound(wa('I want a refund, this is terrible', 'b1'));
    assert.equal(asked.length, 0);
    assert.equal(r.decision.action, 'ignore');
    assert.equal((await Conversation.findOne()).category, 'complaint');
    assert.equal(await Message.countDocuments(), 1, 'saved, no reply');
    const c = await AiCall.findOne().lean();
    assert.deepEqual([c.route, c.category, c.costUsd, c.decision, c.source], ['skipped', 'complaint', 0, 'ignore', 'inbound']);
  });

  test('channel off: saved and tagged, no AI call and no waiting', async () => {
    await Setting.updateOne({}, { 'channelModes.whatsapp': 'off' });
    await processInbound(wa('What are your opening hours?', 'o1'));
    assert.deepEqual([asked.length, await pending(), (await AiCall.findOne()).route, (await Conversation.findOne()).category], [0, 0, 'skipped', 'faq']);
  });

  test('"ok thanks" after our reply: marked replied, no draft, no AI call, tags kept', async () => {
    await processInbound(mail('When are you open?'));
    const r = await processInbound(mail('Ok, thank you 🙏'));
    assert.equal(asked.length, 1);
    assert.equal(r.reply, null);
    const convo = await Conversation.findOne();
    assert.deepEqual([convo.status, convo.category], ['replied', 'faq']);
    assert.equal(await Message.countDocuments({ direction: 'outbound' }), 1);
    assert.deepEqual((await AiCall.find().sort({ createdAt: 1 })).map((c) => c.route), ['claude', 'skipped']);
  });

  test('"ok" is answered when it is the first message or the answer to our question', async () => {
    await processInbound(mail('ok'));
    assert.equal(asked.length, 1);
    await Message.updateOne({ direction: 'outbound' }, { body: 'Shall I book it for you?' });
    await processInbound(mail('ok'));
    assert.equal(asked.length, 2);
  });

  test('"thanks" never hides an older draft that still waits for a person', async () => {
    const { conversation } = await processInbound(mail('When are you open?'));
    await Message.create({ conversation: conversation._id, direction: 'outbound', body: 'Draft', status: 'draft', sentBy: 'ai_approved' });
    await processInbound(mail('thanks'));
    assert.equal(asked.length, 1);
    assert.equal((await Conversation.findOne()).status, 'awaiting_approval');
  });

  // ---- Waiting for more messages ----

  test('three quick messages and a webhook retry: all saved, one AI call with the whole text, one reply', async () => {
    for (const [t, id] of [['Hi', 'm1'], ['I want surf lessons', 'm2'], ['I want surf lessons', 'm2'], ['for 2 people', 'm3']]) await processInbound(wa(t, id));
    assert.equal(asked.length, 0, 'nothing is asked while the customer writes');
    assert.equal(await pending(), 3);
    await answered(1);
    assert.deepEqual(asked, ['Hi\nI want surf lessons\nfor 2 people']);
    assert.equal(await Message.countDocuments({ direction: 'inbound' }), 3);
    assert.equal(await Message.countDocuments({ direction: 'outbound', status: 'sent' }), 1);
    assert.equal((await Conversation.findOne()).status, 'replied');
  });

  test('server restart while messages wait: they are answered once after the start', async () => {
    await processInbound(wa('Hi', 'r1'));
    await processInbound(wa('When are you open?', 'r2'));
    stopDebounce(); // the server stops: every timer is gone
    await new Promise((r) => setTimeout(r, 450));
    assert.equal(asked.length, 0);
    await startDebounce();
    await answered(1);
    assert.deepEqual(asked, ['Hi\nWhen are you open?']);
  });

  test('server stopped during an AI call: answered after the lock ends, not before', async () => {
    await processInbound(wa('Hi', 'l1'));
    stopDebounce();
    await Message.updateMany({}, { pendingUntil: new Date(Date.now() - 1000) });
    const { _id } = await Conversation.findOne();
    await Conversation.updateOne({ _id }, { answeringUntil: new Date(Date.now() + 60_000) });
    await flush(_id);
    assert.equal(asked.length, 0);
    await Conversation.updateOne({ _id }, { answeringUntil: new Date(Date.now() - 1) });
    await flush(_id);
    assert.equal(asked.length, 1);
  });

  test('two servers at the same moment: one AI call, one reply', async () => {
    await processInbound(wa('Hi', 'd1'));
    stopDebounce();
    await Message.updateMany({}, { pendingUntil: new Date(Date.now() - 1) });
    delay = 100;
    const { _id } = await Conversation.findOne();
    await Promise.all([flush(_id), flush(_id), flush(_id)]);
    assert.equal(asked.length, 1);
    assert.equal(await Message.countDocuments({ direction: 'outbound' }), 1);
  });

  test('a message that arrives during the AI call gets its own answer, one after the other', async () => {
    delay = 500;
    await processInbound(wa('First question', 'n1'));
    await until(() => asked.length === 1, 'the first call');
    await processInbound(wa('Second question', 'n2'));
    await answered(2);
    assert.deepEqual(asked, ['First question', 'Second question']);
    assert.equal(most, 1);
  });

  test('a photo in the group: a person checks the reply', async () => {
    await processInbound(wa('[image received]', 'p1', { needsHuman: 'The customer sent a image.' }));
    await processInbound(wa('When are you open?', 'p2'));
    await answered(1);
    assert.equal((await Conversation.findOne()).status, 'awaiting_approval');
    assert.match((await Message.findOne({ direction: 'outbound' })).ai.reason, /sent a image/);
  });

  test('contact blocked during the wait: no AI call', async () => {
    await processInbound(wa('When are you open?', 'k1'));
    await Contact.updateMany({}, { blocked: true });
    await answered(1);
    assert.deepEqual([asked.length, (await AiCall.findOne()).route], [0, 'skipped']);
  });

  test('a failure is tried again; after 3 tries a person is told and no more AI calls are made', async () => {
    await processInbound(wa('When are you open?', 'f1'));
    stopDebounce();
    await Message.updateMany({}, { pendingUntil: new Date(Date.now() - 1) });
    const { _id } = await Conversation.findOne();
    const find = KnowledgeItem.find;
    KnowledgeItem.find = () => { throw new Error('database problem'); };
    try { for (let i = 0; i < 3; i += 1) { await flush(_id); assert.equal(await pending(), 1, 'still waiting'); } } finally { KnowledgeItem.find = find; }
    await flush(_id);
    assert.deepEqual([asked.length, await pending(), (await Conversation.findOne()).status], [0, 0, 'open']);
    assert.ok(await AuditLog.exists({ action: 'message.failed' }));
  });

  test('two webhook calls at once from a new customer: one contact, one chat, one answer', async () => {
    await Promise.all([processInbound(wa('Hi', 'c1')), processInbound(wa('When are you open?', 'c2')), processInbound(wa('Hi', 'c1'))]);
    assert.deepEqual([await Contact.countDocuments(), await Conversation.countDocuments(), await Message.countDocuments()], [1, 1, 2]);
    await answered(1);
    assert.equal(asked.length, 1);
  });

  test('someone who never stops writing is answered after 6 quiet periods at the latest', async () => {
    const { convo } = await receiveInbound(wa('Hi', 'e1'));
    const first = (await Message.findOne()).createdAt.getTime();
    assert.equal((await waitUntil(convo._id, 20_000, new Date(first + 110_000))).getTime(), first + 120_000);
    assert.equal((await waitUntil(convo._id, 20_000, new Date(first + 130_000))).getTime(), first + 130_000, 'never in the past');
  });

  test('who waits: only real WhatsApp messages, not email, the Simulator, tests or 0 seconds', () => {
    const ms = (over) => quietPeriod({ channel: 'whatsapp', source: 'inbound', settings: { whatsappDebounceSeconds: 20 }, ...over });
    assert.equal(ms(), 20_000);
    assert.equal(ms({ settings: {} }), 20_000, 'the default');
    assert.equal(ms({ channel: 'email' }), 0);
    assert.equal(ms({ source: 'test' }), 0);
    assert.equal(ms({ settings: { whatsappDebounceSeconds: 0 } }), 0);
    config.debounceInTests = false;
    assert.equal(ms(), 0);
  });

  test('webhook: when saving fails Meta is asked to send it again, and then it is saved once', async () => {
    const { createApp } = await import('../src/app.js');
    const server = createApp().listen(0);
    const hook = () => fetch(`http://127.0.0.1:${server.address().port}/api/webhooks/whatsapp`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ entry: [{ changes: [{ value: { contacts: [], messages: ['h1', 'h2'].map((id) => ({ from: PHONE, id, type: 'text', text: { body: id } })) } }] }] }),
    });
    const create = Message.create;
    let n = 0;
    Message.create = (...a) => { n += 1; if (n === 2) throw new Error('database problem'); return create.apply(Message, a); };
    try { assert.equal((await hook()).status, 500); } finally { Message.create = create; }
    assert.equal((await hook()).status, 200);
    assert.equal(await Message.countDocuments({ direction: 'inbound' }), 2);
    await answered(1);
    assert.deepEqual(asked, ['h1\nh2']);

    const put = (seconds) => fetch(`http://127.0.0.1:${server.address().port}/api/settings`, {
      method: 'PUT', headers: { 'content-type': 'application/json', 'x-admin-token': 'test-token' }, body: JSON.stringify({ whatsappDebounceSeconds: seconds }),
    });
    assert.equal((await (await put(45)).json()).whatsappDebounceSeconds, 45);
    assert.equal((await put(500)).status, 400);
    server.close();
    server.closeAllConnections();
  });
});
