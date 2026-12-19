/** Training the system's own brain: shadow, readiness, local answers and the learning queue. Fake clients only: never calls the real Claude. */
import { test, before, beforeEach, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

process.env.ADMIN_TOKEN = 'test-token';
process.env.NODE_ENV = 'test';
const { config } = await import('../src/config.js');
const { ANALYSIS_SCHEMA, analyzeMessage, contentSimilarity, detectLanguage, hasNegativeWords, offlineAnalyze, setClaudeClient } = await import('../src/services/ai.js');
const { allPassed, answerMessage, compareBrains, computeReadiness, mayAnswer, rowKey, whyLocal } = await import('../src/services/localBrain.js');
const { amounts, exampleFlags, generalizeReply, groupGaps, namesAPerson, priceConflicts, sameDetails, suggestExamples } = await import('../src/services/learning.js');
const { decide } = await import('../src/services/rules.js');
const { reasonCode, similarity } = await import('../src/services/training.js');
const { AiCall, KnowledgeGap, Message, Setting, TrainingExample } = await import('../src/models/index.js');

const DAY = 864e5;
const knowledge = [
  { title: 'Is there Wi-Fi?', tags: ['wifi'], content: 'Yes, there is free Wi-Fi in every room and in the garden.' },
  { title: 'Is breakfast included?', tags: ['breakfast'], content: 'Breakfast is included in every stay package and is served from 7 to 10.' },
  { title: 'Are drones allowed?', tags: ['drone', 'drones'], content: 'A team member will confirm the rules for drones.', handoff: true },
];
const prices = [
  { id: 'relax', name: 'SURF RELAX', kind: 'per-night', rate: 55, unit: 'per night', includes: [] },
  { id: 'packs', name: 'SURF LESSONS', kind: 'per-lesson', rate: 15, unit: 'per lesson', includes: [] },
  { id: 'room', name: 'ROOM AT SURF VILLA', kind: 'on-request', rate: 0, unit: '', includes: [] },
];
const example = { _id: 'e1', customerMessage: 'Is airport parking available at the villa?', idealReply: 'Dear Guest,\n\nYes, parking at the villa is free for our guests.', category: 'faq', channel: 'any' };
const settings = { tone: 'Friendly', localAnswering: 'on', localRows: ['faq:en', 'spam:en'], localExampleThreshold: 0.8, channelModes: { email: 'auto' }, autoSendCategories: ['faq'], confidenceThreshold: 0.85, maxAutoRepliesPerContactPerHour: 5 };
const good = { category: 'faq', urgency: 'normal', sentiment: 'neutral', language: 'en', confidence: 0.95, needs_human: false, reason: 'x', reply: 'Dear Anna,\n\nYes, parking at the villa is free for our guests.', task_title: null, knowledge_gap: false, gap_question: null };
const real = { model: config.claude.model, escalateModel: config.claude.escalateModel, warn: console.warn };

let calls; let claude;
beforeEach(() => {
  Object.assign(config.claude, { apiKey: 'test-key', model: 'claude-haiku-5-5', escalateModel: '' });
  calls = 0; claude = {};
  setClaudeClient({ beta: { messages: { create: async (body) => {
    calls += 1;
    if (claude instanceof Error) throw claude;
    return { stop_reason: 'end_turn', model: body.model, usage: { input_tokens: 1000, output_tokens: 100 }, content: [{ type: 'text', text: JSON.stringify({ ...good, ...claude }) }] };
  } } } });
});
after(() => {
  Object.assign(config.claude, { apiKey: '', model: real.model, escalateModel: real.escalateModel });
  console.warn = real.warn;
  setClaudeClient(undefined);
});

const withExample = (text, over = {}) => [{ example: { ...example, ...over }, score: similarity(text, over.customerMessage ?? example.customerMessage) }];
const PARKING = 'Is airport parking available at the villa?';
const ask = (text = PARKING, { over = {}, ready = true, unseen, complained, ...input } = {}) => answerMessage(
  { channel: 'email', contact: { name: 'Anna Berg' }, text, settings: { ...settings, ...over }, knowledge, prices, examples: withExample(text), businessName: 'Surf School', ...input },
  { loadRow: async () => ({ samples: 30, agreement: 1, ready }), unseen, complained },
);

// ---- Shadow ----

test('shadow: the two brains agree when the category and the source are the same', () => {
  const local = (text, examples = []) => offlineAnalyze({ channel: 'email', contact: {}, text, knowledge, examples, prices });
  const compare = (text, claudeAnswer, examples = []) => compareBrains({ local: local(text, examples), claude: claudeAnswer, knowledge, examples });

  const wifi = local('Is there wifi?');
  assert.equal(wifi.source.kind, 'knowledge');
  const same = { category: wifi.category, reply: 'Hi Anna! Yes, we have free Wi-Fi in every room and also in the garden.' };
  assert.deepEqual(compare('Is there wifi?', same), { category: wifi.category, language: 'en', source: 'knowledge', sameCategory: true, sameSource: true, agreed: true });
  assert.equal(compare('Is there wifi?', { ...same, category: 'lead' }).agreed, false, 'another category');
  assert.equal(compare('Is there wifi?', { ...same, reply: 'Breakfast is included in every stay package, from 7 to 10.' }).sameSource, false, 'built on another knowledge item');
  assert.equal(compare('Is there wifi?', { ...same, reply: 'Yes, there is Wi-Fi in every room and in the garden for $5.' }).sameSource, false, 'a price the source does not have');
  assert.equal(compare('Is there wifi?', { ...same, reply: '' }).sameSource, false);

  const parked = compare(PARKING, good, withExample(PARKING));
  assert.deepEqual([parked.source, parked.agreed], ['example', true]);

  const spam = compare('You have won the lottery', { category: 'spam', reply: '' });
  assert.deepEqual([spam.source, spam.agreed], ['none', true]);
  const unknown = { category: 'other', reply: 'Thank you, a colleague will write to you soon.' };
  assert.equal(compare('Hello my friends', unknown).sameSource, true, 'both answered without facts');
});

test('shadow: runs beside every Claude answer, never changes it, and stays away when it is off or Claude did not answer', async () => {
  const shadow = await ask(undefined, { over: { localAnswering: 'shadow' } });
  assert.deepEqual([calls, shadow.model, shadow.reply, shadow.call.route, shadow.call.shadow.agreed], [1, 'claude-haiku-5-5', good.reply, 'claude', true]);
  assert.ok(!JSON.stringify(shadow.call).includes('parking'), 'no text in the record');
  assert.equal((await ask(undefined, { over: { localAnswering: undefined } })).call.shadow.agreed, true, 'shadow is the default');

  assert.equal((await ask(undefined, { over: { localAnswering: 'off' } })).call.shadow, undefined);
  claude = Object.assign(new Error('x'), { status: 400 });
  console.warn = () => {};
  const failed = await ask(undefined, { over: { localAnswering: 'shadow' } });
  console.warn = real.warn;
  assert.deepEqual([failed.call.route, failed.call.shadow, 'source' in failed], ['fallback', undefined, false]);
});

test('shadow: a fault in the local brain does not stop the answer of Claude', async () => {
  console.warn = () => {};
  const a = await answerMessage({ channel: 'email', contact: { name: { split() { throw new Error('broken'); } } }, text: 'Is there wifi?', settings, knowledge, prices, examples: [], businessName: 'x' });
  console.warn = real.warn;
  assert.deepEqual([a.reply, a.call.shadow], [good.reply, undefined]);
});

// ---- Readiness ----

const samples = (n, agreed, over = {}) => Array.from({ length: n }, (_, i) => ({ message: `${over.category ?? 'faq'}${i}`, shadow: { category: 'faq', language: 'en', agreed: i < agreed, ...over } }));

test('readiness: at least 30 samples and at least 95% agreement, never for complaints, payments or a language without a template', () => {
  const ready = (n, agreed, over) => computeReadiness({ calls: samples(n, agreed, over) })[0].ready;
  assert.deepEqual([ready(29, 29), ready(30, 30), ready(40, 38), ready(40, 37), ready(1000, 949)], [false, true, true, false, false]);
  assert.deepEqual(['complaint', 'payment'].map((category) => ready(50, 50, { category })), [false, false]);
  assert.deepEqual(['de', 'si', 'ta', 'singlish', 'fr'].map((language) => ready(50, 50, { language })), [true, true, true, false, false]);
  const rows = computeReadiness({ calls: [...samples(3, 3, { category: 'spam' }), ...samples(5, 1), ...samples(2, 2, { language: 'si' })], ticked: ['faq:en'] });
  assert.deepEqual(rows.map((r) => [r.key, r.samples, r.agreed, r.ticked]), [['faq:en', 5, 1, true], ['spam:en', 3, 3, false], ['faq:si', 2, 2, false]]);
});

test('readiness: counts how often a person changed the draft', () => {
  const replies = [
    { ai: { replyTo: 'faq0' }, status: 'sent', sentBy: 'ai_approved' },
    { ai: { replyTo: 'faq1', originalDraft: 'x' }, status: 'sent', sentBy: 'human' },
    { ai: { replyTo: 'faq2' }, status: 'draft', sentBy: 'ai_approved' },
    { ai: { replyTo: 'faq3' }, status: 'sent', sentBy: 'ai_auto' },
  ];
  const [row] = computeReadiness({ calls: samples(5, 5), replies });
  assert.deepEqual([row.reviewed, row.edited, row.editedRate], [2, 1, 0.5]);
  assert.equal(computeReadiness({ calls: samples(5, 5) })[0].editedRate, null);
});

// ---- Answering alone ----

test('local answer: a ready and ticked row with a matching example is answered without Claude', async () => {
  const a = await ask();
  assert.deepEqual([calls, a.model, a.call.route, a.call.costUsd, a.examplesUsed], [0, 'local-rules', 'local', 0, ['e1']]);
  assert.equal(a.reason, 'Answered locally: matches a training example (100% similar).');
  assert.equal(a.reply, 'Dear Anna,\n\nYes, parking at the villa is free for our guests.');
  // It follows the same rules as every other answer, and the reason says both things.
  const d = decide({ analysis: a, settings, channel: 'email', contact: {} });
  assert.deepEqual([d.action, d.reason.startsWith('Answered locally:')], ['auto_send', true]);
  const draft = decide({ analysis: a, settings: { ...settings, channelModes: { email: 'draft' } }, channel: 'email', contact: {} });
  assert.deepEqual([draft.action, reasonCode(draft.reason).code], ['draft', reasonCode('Channel is in Draft and approve mode.').code]);

  const spam = await ask('You have won the lottery, click here to claim');
  assert.deepEqual([calls, spam.category, spam.reason], [0, 'spam', 'Answered locally: it looks like spam.']);
});

test('local answer: asks Claude when the row is not ready, not ticked, not allowed here, or the setting is not "on"', async () => {
  const cases = [{ ready: false }, { over: { localRows: [] } }, { over: { localRows: ['faq:si'] } }, { unseen: true }, { complained: true }, { over: { localAnswering: 'shadow' } }, { over: { localAnswering: 'off' } }];
  for (const [i, c] of cases.entries()) {
    const a = await ask(undefined, c);
    assert.deepEqual([a.call.route, calls], ['claude', i + 1], JSON.stringify(c));
  }
});

test('local answer: never for complaints, payments, quotes, unhappy words, handoff items, other languages or a poor match', () => {
  const why = (text, { example: ex = {}, examples, over = {} } = {}) => {
    const list = examples ?? withExample(text, { customerMessage: text, ...ex }); // a perfect example, so only the rule under test decides
    const input = { channel: 'email', contact: {}, text, knowledge, examples: list, prices, settings: { ...settings, ...over } };
    const local = offlineAnalyze(input);
    const checks = mayAnswer({ ...input, local, row: { ready: true }, settings: { ...input.settings, localRows: [rowKey(local.category, local.language)] } });
    return allPassed(checks) ? whyLocal(checks) : null;
  };
  assert.match(why(PARKING), /^matches a training example/);
  assert.equal(why('The room was terrible and dirty, is parking free?'), null, 'complaint');
  assert.equal(why('Is parking free? The last driver was late'), null, 'unhappy words without a complaint rule');
  assert.equal(why('Can I pay the parking with a card?'), null, 'payment, even when the example says faq');
  assert.equal(why('How much are 3 surf lessons for 2 people?'), null, 'quote');
  assert.equal(why('Are drones allowed at the beach?'), null, 'the knowledge item says a person confirms it');
  assert.equal(why('Gibt es einen Parkplatz und ist das Zimmer mit Frühstück?'), null, 'no template for German');
  assert.equal(why('mata parking ekak thiyenawa da'), null, 'no template for Singlish');
  assert.equal(why(PARKING, { example: { category: 'personal' } }), null, 'private matters');
  assert.equal(why(PARKING, { example: { idealReply: 'Dear Peter,\n\nYes, parking is free.' } }), null, 'the reply greets somebody else');
  assert.equal(why(PARKING, { example: { idealReply: 'ආයුබෝවන්,\n\nඔව්, වාහන නැවැත්වීම නොමිලේ.' } }), null, 'the reply is in another language');
  assert.equal(why('Is there wifi?', { examples: [] }), null, 'a knowledge item alone is not enough');

  const close = 'Is airport parking available at the villa garden?';
  assert.match(why(close, { examples: withExample(close) }), /similar/);
  assert.equal(why(close, { examples: withExample(close), over: { localExampleThreshold: 0.99 } }), null, 'below the threshold from Settings');
  for (const [asked, taught] of [['Is airport parking available for 5 nights?', 'Is airport parking available for 2 nights?'], ['Is airport parking available today?', 'Is airport parking available tomorrow?']]) {
    assert.equal(why(asked, { example: { customerMessage: taught }, over: { localExampleThreshold: 0.6 } }), null, asked);
  }
});

// ---- The words of every language ----

test('Sinhala and Tamil words stay whole, so the same question matches and another one does not', () => {
  assert.equal(contentSimilarity('ඔබේ විවෘත වේලාවන් මොනවාද?', 'ඔබේ විවෘත වේලාවන් මොනවාද?'), 1);
  assert.equal(contentSimilarity('ඔබේ විවෘත වේලාවන් මොනවාද?', 'සර්ෆින් පාඩමක මිල කීයද?'), 0);
  assert.equal(Math.round(similarity('உங்கள் திறக்கும் நேரம் என்ன?', 'உங்கள் திறக்கும் நேரம் என்ன?') * 100), 100);
  assert.equal(sameDetails('අද කාමර තියෙනවද', 'හෙට කාමර තියෙනවද'), false);
  assert.equal(detectLanguage('What is the price per night, per person?'), 'en');
  assert.deepEqual(['මේක හරිම නරකයි', 'இது மிகவும் மோசமான சேவை', 'Is there wifi?', 'ඔබේ විවෘත වේලාවන් මොනවාද?'].map(hasNegativeWords), [true, true, false, false]);
});

// ---- The learning queue ----

test('a saved reply does not keep the name of the first customer', () => {
  const cases = [['Dear Anna,\n\nYes.', 'Dear Guest,\n\nYes.'], ['Dear Anna Berg,\nYes.', 'Dear Guest,\nYes.'], ['Hi Anna, yes!', 'Hi there, yes!'], ['Hello José! Yes', 'Hello! Yes'], ['ආයුබෝවන් Anna,\n\nඔව්', 'ආයුබෝවන්,\n\nඔව්'], ['வணக்கம் அன்னா,\n\nஆம்', 'வணக்கம்,\n\nஆம்']];
  for (const [from, to] of cases) assert.equal(generalizeReply(from), to);
  for (const same of ['Dear Guest,\nYes.', 'Hello,\nYes', 'Hi there, yes', 'Hello from Freedom, we are open', 'Yes, we do.', 'வணக்கம்,\n\nஆம்']) assert.equal(namesAPerson(same), false, same);
});

test('suggested examples: the same question once, the most asked first, without what an example already teaches', () => {
  const draft = (messageId, question, over = {}) => ({ messageId, conversationId: 'c', question, reply: 'Dear Anna,\n\nYes, Anna, we do.', channel: 'email', category: 'faq', language: 'en', name: 'Anna Berg', at: new Date(2026, 0, 30 - messageId), ...over });
  const list = suggestExamples([
    draft(1, 'Do you have towels?'), draft(2, 'Can you pick us up from the airport?'), draft(3, 'is airport pick up possible?'), draft(4, PARKING), draft(5, 'Do you have towels?', { channel: 'whatsapp' }), draft(6, '  '),
  ], [example]);
  assert.deepEqual(list.map((s) => [s.question, s.count, s.messageIds, s.channel]), [
    ['Can you pick us up from the airport?', 2, [2, 3], 'email'], ['Do you have towels?', 1, [1], 'email'], ['Do you have towels?', 1, [5], 'whatsapp'],
  ]);
  assert.equal(list[0].reply, 'Dear Guest,\n\nYes, Anna, we do.');
  assert.equal(list[0].nameLeft, true, 'the name is still in the text: a person must look');
});

test('missing knowledge: the same question once with a count', () => {
  const gap = (n, question) => ({ _id: n, question, createdAt: new Date(2026, 0, 30 - n), conversation: 'c' });
  const list = groupGaps([gap(1, 'Is there a swimming pool?'), gap(2, 'Do you allow pets?'), gap(3, 'Do you have a swimming pool?')]);
  assert.deepEqual(list.map((g) => [g.question, g.count, g.ids]), [['Is there a swimming pool?', 2, [1, 3]], ['Do you allow pets?', 1, [2]]]);
});

test('prices: a text is compared with the live price list', () => {
  assert.deepEqual([...amounts('$1,200 or 1200 USD or Rs. 500')], ['usd1200', 'lkr500']);
  const said = (text) => priceConflicts(text, prices).map((x) => [x.said, x.item]);
  assert.deepEqual(said('SURF RELAX: $55 per night'), []);
  assert.deepEqual(said('SURF RELAX costs $165 for 3 nights'), []);
  assert.deepEqual(said('Price: {{price:relax}}'), []);
  assert.deepEqual(said('SURF RELAX: $60 per night'), [['$60', 'SURF RELAX']]);
  assert.deepEqual(said('A surf lesson is $20 per lesson. Tea is free.'), [['$20', 'SURF LESSONS']]);
  assert.deepEqual(said('It costs $60 per night'), [['$60', undefined]]);
  assert.deepEqual(said('The bus is Rs. 70'), [], 'another currency is not in the price list');
  assert.deepEqual(priceConflicts('$60 per night', []), [], 'no price list, nothing to compare');
});

test('example hygiene: near-duplicates, unused for 30 days, wrong prices', () => {
  const now = new Date('2026-12-19T08:00:00Z');
  const ex = (_id, customerMessage, over = {}) => ({ _id, customerMessage, idealReply: 'Yes.', channel: 'any', active: true, createdAt: new Date(now - 5 * DAY), ...over });
  const flags = exampleFlags([
    ex('new', 'Is there airport parking at the villa?'),
    ex('old', PARKING, { createdAt: new Date(now - 60 * DAY), lastUsedAt: new Date(now - 2 * DAY) }),
    ex('idle', 'Do you allow pets?', { createdAt: new Date(now - 60 * DAY), lastUsedAt: new Date(now - 31 * DAY) }),
    ex('price', 'How much is surf relax?', { idealReply: 'SURF RELAX is $50 per night.' }),
    ex('off', 'Do you allow pets?', { active: false }),
  ], prices, now);
  assert.deepEqual(Object.fromEntries(flags), {
    new: { duplicateOf: PARKING }, old: {}, idle: { unused: true },
    price: { prices: [{ said: '$50', item: 'SURF RELAX', live: '$55 per night' }] },
  });
});

test('the question for missing knowledge is part of the answer format', () => {
  for (const key of ['knowledge_gap', 'gap_question']) assert.ok(ANALYSIS_SCHEMA.required.includes(key) && ANALYSIS_SCHEMA.properties[key]);
});

// ---- The whole way, against its own throw-away database ----
const uri = process.env.MONGODB_URI_TEST?.replace(/(\/[^/?]+)(\?|$)/, '$1-local$2');
describe('with a database', { skip: !uri && 'set MONGODB_URI_TEST to run' }, () => {
  let server; let base; let processInbound;
  const api = async (path, { method = 'GET', body } = {}) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-admin-token': 'test-token' }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  before(async () => {
    await mongoose.connect(uri);
    await mongoose.connection.dropDatabase();
    ({ processInbound } = await import('../src/services/pipeline.js'));
    const { createApp } = await import('../src/app.js');
    server = createApp().listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}/api`;
  });
  after(async () => {
    server?.close(); server?.closeAllConnections();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  const mail = (text, email = 'anna@example.com') => processInbound({ channel: 'email', from: { email, name: 'Anna' }, text });

  test('shadow results build the readiness table, and a ready, ticked row is answered without Claude', async () => {
    await Setting.create({ key: 'global', channelModes: { email: 'draft', whatsapp: 'draft' } });
    await TrainingExample.create({ customerMessage: PARKING, idealReply: example.idealReply, category: 'faq' });
    const first = await mail(PARKING);
    assert.equal(calls, 1);
    const saved = await AiCall.findOne().lean();
    assert.deepEqual([saved.route, saved.shadow.agreed, saved.shadow.source], ['claude', true, 'example']);
    assert.equal(String(first.reply.ai.replyTo), String(first.inbound._id));

    await api(`/conversations/${first.conversation._id}/messages/${first.reply._id}/approve`, { method: 'POST', body: { body: 'Dear Anna, yes it is.' } });
    let table = (await api('/agent/readiness')).body;
    assert.deepEqual([table.mode, table.rows.length, table.rows[0].key, table.rows[0].samples, table.rows[0].editedRate, table.rows[0].ready], ['shadow', 1, 'faq:en', 1, 1, false]);

    // 29 more real samples; calls from Try it and the Simulator must not count
    const { _id, createdAt, updatedAt, message, ...call } = saved;
    await AiCall.insertMany(Array.from({ length: 28 }, () => ({ ...call })));
    await AiCall.insertMany([{ ...call, source: 'try' }, { ...call, source: 'test' }, { ...call, createdAt: new Date(Date.now() - 91 * DAY) }]);
    await api('/settings', { method: 'PUT', body: { localAnswering: 'on', localRows: ['faq:en', 'faq:en'] } });
    assert.deepEqual([...(await Setting.get()).localRows], ['faq:en']);
    table = (await api('/agent/readiness')).body;
    assert.deepEqual([table.rows[0].samples, table.rows[0].ready, table.rows[0].ticked], [29, false, true]);
    calls = 0;
    await mail(PARKING, 'b@example.com'); // sample 30, still answered by Claude
    assert.equal(calls, 1);

    const local = await mail(PARKING, 'c@example.com');
    assert.deepEqual([calls, local.reply.ai.model, local.reply.status], [1, 'local-rules', 'draft']);
    assert.ok(local.reply.ai.reason.startsWith('Answered locally:'));
    const record = await AiCall.findOne({ route: 'local' }).lean();
    assert.deepEqual([record.model, record.costUsd, record.shadow], ['local-rules', 0, undefined]);

    // The same customer once complained: Claude reads the next message again.
    await mongoose.connection.collection('conversations').updateOne({ _id: local.conversation._id }, { $set: { category: 'complaint' } });
    await mail(PARKING, 'c@example.com');
    assert.equal(calls, 2);
    assert.equal((await api('/settings', { method: 'PUT', body: { localRows: ['x'] } })).status, 400);
    assert.equal((await api('/settings', { method: 'PUT', body: { localExampleThreshold: 0.3 } })).status, 400);
  });

  test('approved Claude drafts are suggested, and only a click makes them examples', async () => {
    await Promise.all([Message, AiCall, TrainingExample].map((m) => m.deleteMany()));
    claude = { reply: 'Dear Anna,\n\nYes, we have towels for every guest.' };
    const sent = [];
    for (const [text, email] of [['Do you have towels?', 'd@example.com'], ['do you have any towels', 'e@example.com']]) {
      const r = await mail(text, email);
      await api(`/conversations/${r.conversation._id}/messages/${r.reply._id}/approve`, { method: 'POST', body: {} });
      sent.push(String(r.reply._id));
    }
    const { body: list } = await api('/agent/suggested');
    assert.deepEqual([list.length, list[0].count, list[0].channel], [1, 2, 'email']);
    assert.equal(list[0].reply, 'Dear Guest,\n\nYes, we have towels for every guest.');
    assert.equal(await TrainingExample.countDocuments(), 0);
    assert.equal((await api('/agent/review')).body.counts.suggested, 1);

    const r = await api('/agent/examples', { method: 'POST', body: { customerMessage: list[0].question, idealReply: list[0].reply, channel: 'email', source: 'approved', messageIds: list[0].messageIds } });
    assert.equal(r.status, 201);
    assert.equal(await Message.countDocuments({ _id: { $in: sent }, learnStatus: 'learned' }), 2);
    assert.deepEqual((await api('/agent/suggested')).body, []);
    const [saved] = (await api('/agent/examples')).body;
    assert.deepEqual([saved.source, saved.flags], ['approved', {}]);
    assert.equal((await api('/agent/examples', { method: 'POST', body: { customerMessage: 'xx', idealReply: 'yy', messageIds: ['bad'] } })).status, 400);
  });

  test('missing knowledge is saved from the answer of Claude, grouped, and closed', async () => {
    claude = { knowledge_gap: true, gap_question: 'Is there a swimming pool?' };
    await mail('Is there a pool?', 'f@example.com');
    claude = { knowledge_gap: true, gap_question: 'Do you have a swimming pool?' };
    await mail('Can we swim in a pool?', 'g@example.com');
    claude = { knowledge_gap: true, gap_question: null };
    await mail('Hello everybody', 'h@example.com');
    const { body: gaps } = await api('/agent/gaps');
    assert.deepEqual([gaps.length, gaps[0].count, gaps[0].question], [1, 2, 'Do you have a swimming pool?']);
    assert.deepEqual((await api('/agent/gaps/close', { method: 'POST', body: { ids: gaps[0].ids, status: 'added' } })).body, { closed: 2 });
    assert.deepEqual([(await api('/agent/gaps')).body, await KnowledgeGap.countDocuments({ status: 'added' })], [[], 2]);
    assert.equal((await api('/agent/gaps/close', { method: 'POST', body: { ids: ['bad'], status: 'added' } })).status, 400);
  });
});

test('analyzeMessage itself still only asks Claude', async () => {
  const a = await analyzeMessage({ channel: 'email', contact: {}, text: PARKING, settings, knowledge, prices, examples: withExample(PARKING), businessName: 'x' });
  assert.deepEqual([calls, a.call.shadow, a.call.route], [1, undefined, 'claude']);
});
