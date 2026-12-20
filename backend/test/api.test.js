/**
 * End-to-end API test against a real MongoDB.
 * Runs only when MONGODB_URI_TEST is set, e.g.
 *   MONGODB_URI_TEST=mongodb://localhost:27017/smart-inbox-test npm test
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const uri = process.env.MONGODB_URI_TEST;
const skip = !uri && 'set MONGODB_URI_TEST to run';
process.env.ADMIN_TOKEN = 'test-token';
process.env.ANTHROPIC_API_KEY = ''; // offline brain for deterministic tests
process.env.NODE_ENV = 'test';

let server;
let base;
const h = { 'content-type': 'application/json', 'x-admin-token': 'test-token' };
const call = async (method, path, body) => {
  const res = await fetch(base + path, { method, headers: h, body: body && JSON.stringify(body) });
  return { status: res.status, data: res.status === 204 ? null : await res.json() };
};

before(async () => {
  if (skip) return;
  const { createApp } = await import('../src/app.js');
  const { KnowledgeItem, Setting } = await import('../src/models/index.js');
  await mongoose.connect(uri);
  await mongoose.connection.dropDatabase();
  await KnowledgeItem.create({ title: 'Opening hours', tags: ['hours'], content: 'Open 9am to 6pm, Monday to Friday.' });
  await Setting.create({ key: 'global', channelModes: { email: 'auto', whatsapp: 'auto' }, businessHours: { timezone: 'UTC', start: '00:00', end: '23:59', days: [0, 1, 2, 3, 4, 5, 6] } });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
});

after(async () => {
  if (skip) return;
  server.close();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

test('rejects requests without the admin token', { skip }, async () => {
  const res = await fetch(`${base}/conversations`);
  assert.equal(res.status, 401);
});

test('FAQ on WhatsApp is auto-replied', { skip }, async () => {
  const { status, data } = await call('POST', '/simulate', { channel: 'whatsapp', phone: '94770000001', name: 'Test', text: 'What are your opening hours?' });
  assert.equal(status, 201);
  assert.equal(data.decision.action, 'auto_send');
  assert.equal(data.reply.status, 'sent');
});

test('complaint becomes a draft, then a person edits and approves it', { skip }, async () => {
  const { data } = await call('POST', '/simulate', { channel: 'email', email: 'c@example.com', subject: 'Bad', text: 'I am not happy and want a refund' });
  assert.equal(data.decision.action, 'draft');
  const convo = await call('GET', `/conversations/${data.conversationId}`);
  assert.equal(convo.data.conversation.status, 'awaiting_approval');
  const draft = convo.data.messages.find((m) => m.status === 'draft');
  const approved = await call('POST', `/conversations/${data.conversationId}/messages/${draft._id}/approve`, { body: 'So sorry, calling you now.' });
  assert.equal(approved.data.status, 'sent');
  assert.equal(approved.data.sentBy, 'human');
  assert.ok(approved.data.ai.originalDraft);
});

test('support request creates a task and stats add up', { skip }, async () => {
  await call('POST', '/simulate', { channel: 'email', email: 's@example.com', text: 'Our website is not working' });
  const tasks = await call('GET', '/tasks');
  assert.ok(tasks.data.length >= 1);
  const stats = await call('GET', '/stats');
  assert.ok(stats.data.byChannel.email >= 2);
});

test('email preview: the same layout and subject as the sent email, and nothing is sent or saved', { skip }, async () => {
  const { Conversation, Message, Setting } = await import('../src/models/index.js');
  const { renderEmail } = await import('../src/services/emailTemplate.js');
  const { buildImapReply, parseRawEmail } = await import('../src/channels/imap.js');
  const { config } = await import('../src/config.js');
  const mail = await call('POST', '/simulate', { channel: 'email', email: 'preview@example.com', name: 'Anna', subject: 'Room for 7 nights', text: 'What are your opening hours?' });
  const id = mail.data.conversationId;
  const convo = await Conversation.findById(id).populate('contact');
  const saved = await Message.countDocuments();
  const body = 'Dear Anna,\n\nBEACH CAMP\n- MODERATE SURF: 490 EUR per person\n  6 surf lessons · 2 yoga sessions';
  const { status, data } = await call('POST', `/conversations/${id}/email-preview`, { body });
  assert.equal(status, 200);
  const sent = renderEmail({ body, branding: (await Setting.get()).emailBranding, language: convo.contact.language, fallbackName: config.businessName });
  assert.deepEqual([data.html, data.text, data.to], [sent.html, sent.text, 'preview@example.com']);
  assert.match(data.html, /490 EUR/);
  const { raw } = await buildImapReply({ to: data.to, subject: convo.subject, body: sent.text, html: sent.html });
  assert.equal(data.subject, (await parseRawEmail(raw)).input.subject);
  assert.equal(await Message.countDocuments(), saved);

  assert.equal((await call('POST', `/conversations/${id}/email-preview`, { body: '  ' })).status, 400);
  assert.equal((await call('POST', `/conversations/${new mongoose.Types.ObjectId()}/email-preview`, { body })).status, 404);
  const wa = await Conversation.findOne({ channel: 'whatsapp' });
  assert.equal((await call('POST', `/conversations/${wa._id}/email-preview`, { body })).status, 400);
  const open = await fetch(`${base}/conversations/${id}/email-preview`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body }) });
  assert.equal(open.status, 401);
  assert.match(open.headers.get('content-security-policy'), /img-src 'self' data: https:;/, 'the logo may load in the preview');
  assert.match(open.headers.get('content-security-policy'), /script-src 'self';/);
});

test('validation errors return 400', { skip }, async () => {
  const { status } = await call('POST', '/simulate', { channel: 'email', text: 'no email given' });
  assert.equal(status, 400);
});

test('WhatsApp webhook verification', { skip }, async () => {
  process.env.WHATSAPP_VERIFY_TOKEN = 'x';
  const res = await fetch(`${base}/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=123`);
  assert.equal(res.status, 403);
});

const waHook = (body) => fetch(`${base}/webhooks/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const waitFor = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v || Date.now() > end) return v;
    await new Promise((r) => setTimeout(r, 50));
  }
};

test('WhatsApp webhook: message in, auto-reply, delivery status, reaction ignored', { skip }, async () => {
  const { Message, Conversation } = await import('../src/models/index.js');
  const value = (messages) => ({ entry: [{ changes: [{ field: 'messages', value: { contacts: [{ wa_id: '94779990001', profile: { name: 'Hook' } }], messages } }] }] });
  assert.equal((await waHook(value([{ from: '94779990001', id: 'wamid.hook1', type: 'text', text: { body: 'What are your opening hours?' } }]))).status, 200);
  // This chat's own reply, once it is sent: an earlier test also made a reply with "9am" in it.
  const reply = await waitFor(async () => {
    const c = await Conversation.findOne({ externalThreadId: '94779990001', status: 'replied' });
    return c && Message.findOne({ conversation: c._id, direction: 'outbound', sentBy: 'ai_auto', body: /9am/ });
  });
  assert.ok(reply, 'auto-reply was created');

  // Meta later reports the reply as read
  await waHook({ entry: [{ changes: [{ value: { statuses: [{ id: reply.externalId, status: 'read' }] } }] }] });
  assert.ok(await waitFor(async () => (await Message.findById(reply._id)).delivery === 'read'));

  // A 👍 reaction must not create a message or a reply
  const before = await Message.countDocuments();
  await waHook(value([{ from: '94779990001', id: 'wamid.hook2', type: 'reaction', reaction: { emoji: '👍', message_id: 'wamid.hook1' } }]));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(await Message.countDocuments(), before);

  // A voice note goes to a person even in auto mode
  await waHook(value([{ from: '94779990001', id: 'wamid.hook3', type: 'audio', audio: { id: 'a' } }]));
  const convo = await waitFor(async () => {
    const c = await Conversation.findOne({ externalThreadId: '94779990001' });
    return c?.status === 'awaiting_approval' ? c : null;
  });
  assert.ok(convo, 'voice note conversation waits for approval');
});

test('WhatsApp delivery failure marks the message failed with a reason', { skip }, async () => {
  const { Message } = await import('../src/models/index.js');
  const sent = await Message.findOne({ direction: 'outbound', externalId: /^sim-wa/ });
  await waHook({ entry: [{ changes: [{ value: { statuses: [{ id: sent.externalId, status: 'failed', errors: [{ code: 131026, title: 'Undeliverable' }] }] } }] }] });
  const failed = await waitFor(async () => { const m = await Message.findById(sent._id); return m.status === 'failed' ? m : null; });
  assert.match(failed.error, /could not deliver/);
});

test('channels status and template endpoint', { skip }, async () => {
  const { data } = await call('GET', '/channels');
  assert.equal(data.gmail.connected, false);
  assert.equal(data.whatsapp.connected, false);
  assert.equal('refreshToken' in data.gmail, false, 'token never leaves the server');
  const list = await call('GET', '/conversations?channel=whatsapp');
  const id = list.data.items[0]._id;
  const detail = await call('GET', `/conversations/${id}`);
  assert.equal(detail.data.whatsapp.windowOpen, true);
  const tpl = await call('POST', `/conversations/${id}/whatsapp-template`);
  assert.equal(tpl.status, 400); // no WHATSAPP_TEMPLATE_NAME in the test env
  assert.equal((await call('POST', '/channels/gmail/connect')).status, 400); // no Google keys in the test env
});

test('Agent: training example changes the answer, and performance counts review outcomes', { skip }, async () => {
  const question = 'Do you deliver to Kandy?';
  const before = await call('POST', '/agent/try', { text: question, channel: 'whatsapp' });
  assert.equal(before.status, 200);
  assert.notEqual(before.data.analysis.reply, 'Yes! Delivery to Kandy takes 2 days (Rs. 450).');

  // A person edits a draft: it shows up in Improve → Edited, then becomes a training example
  const { data: sim } = await call('POST', '/simulate', { channel: 'email', email: 'learn@example.com', subject: 'Delivery', text: question });
  const convo = await call('GET', `/conversations/${sim.conversationId}`);
  const draft = convo.data.messages.find((m) => m.status === 'draft');
  await call('POST', `/conversations/${sim.conversationId}/messages/${draft._id}/approve`, { body: 'Yes! Delivery to Kandy takes 2 days (Rs. 450).' });
  const review = await call('GET', '/agent/review?type=edited');
  const item = review.data.items.find((i) => i.messageId === draft._id);
  assert.ok(item, 'edited draft is listed');
  assert.equal(item.customerMessage, question);
  assert.equal(item.finalReply, 'Yes! Delivery to Kandy takes 2 days (Rs. 450).');

  const created = await call('POST', '/agent/examples', { customerMessage: item.customerMessage, idealReply: item.finalReply, category: 'faq', source: 'edited', messageId: item.messageId });
  assert.equal(created.status, 201);
  const after = await call('GET', '/agent/review?type=edited');
  assert.equal(after.data.items.some((i) => i.messageId === draft._id), false, 'learned drafts leave the queue');

  const tried = await call('POST', '/agent/try', { text: question, channel: 'whatsapp' });
  assert.equal(tried.data.analysis.reply, 'Yes! Delivery to Kandy takes 2 days (Rs. 450).');
  assert.equal(tried.data.examples[0].id, created.data._id);

  // A real message now uses the example, and its use is counted
  const { data: real } = await call('POST', '/simulate', { channel: 'whatsapp', phone: '94775550099', text: question });
  assert.equal(real.analysis.reply, 'Yes! Delivery to Kandy takes 2 days (Rs. 450).');
  const list = await call('GET', '/agent/examples');
  assert.equal(list.data.find((e) => e._id === created.data._id).uses, 1);

  const perf = await call('GET', '/agent/performance?days=7');
  assert.equal(perf.status, 200);
  assert.ok(perf.data.totals.edited >= 1);
  assert.ok(perf.data.totals.auto >= 1);
  assert.equal(perf.data.daily.length, 7);
  assert.equal(perf.data.training.activeExamples, 1);
  assert.ok(Array.isArray(perf.data.suggestions));

  const del = await fetch(`${base}/agent/examples/${created.data._id}`, { method: 'DELETE', headers: h });
  assert.equal(del.status, 204);
});
