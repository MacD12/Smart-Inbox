/** The decision record: the own brain's checklist, the steps of a message, and reading it back. Fake clients only: never calls the real Claude. */
import { test, before, beforeEach, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

process.env.ADMIN_TOKEN = 'test-token';
process.env.NODE_ENV = 'test';
const { config } = await import('../src/config.js');
const { OFFLINE_LANGUAGES, contentSimilarity, detectLanguage, findKnowledge, hasNegativeWords, keywordCategory, offlineAnalyze, setClaudeClient } = await import('../src/services/ai.js');
const { allPassed, answerMessage, mayAnswer, rowKey, sourcesOf, whyLocal } = await import('../src/services/localBrain.js');
const { lessonReply, namesAPerson, sameDetails } = await import('../src/services/learning.js');
const { buildQuote } = await import('../src/services/quote.js');
const { STAGES, buildTrace } = await import('../src/services/decision.js');
const { decide } = await import('../src/services/rules.js');
const { similarity } = await import('../src/services/training.js');
const { AiCall, Contact, Conversation, KnowledgeGap, KnowledgeItem, Message, Setting, TrainingExample } = await import('../src/models/index.js');

const knowledge = [
  { _id: 'k1', title: 'Is there Wi-Fi?', tags: ['wifi'], content: 'Yes, there is free Wi-Fi in every room and in the garden.' },
  { _id: 'k2', title: 'Is breakfast included?', tags: ['breakfast'], content: 'Breakfast is included in every stay package and is served from 7 to 10.' },
  { _id: 'k3', title: 'Are drones allowed?', tags: ['drone', 'drones'], content: 'A team member will confirm the rules for drones.', handoff: true },
];
const prices = [
  { id: 'relax', name: 'SURF RELAX', kind: 'per-night', rate: 55, unit: 'per night', includes: [] },
  { id: 'packs', name: 'SURF LESSONS', kind: 'per-lesson', rate: 15, unit: 'per lesson', includes: [] },
];
const PARKING = 'Is airport parking available at the villa?';
const example = { _id: 'e1', customerMessage: PARKING, idealReply: 'Dear Guest,\n\nYes, parking at the villa is free for our guests.', category: 'faq', channel: 'any' };
const settings = { tone: 'Friendly', localAnswering: 'on', localRows: ['faq:en', 'spam:en'], localExampleThreshold: 0.8, channelModes: { email: 'auto', whatsapp: 'auto' }, autoSendCategories: ['faq'], confidenceThreshold: 0.85, maxAutoRepliesPerContactPerHour: 5 };
const ready = { samples: 30, agreement: 1, ready: true };
const [HAIKU, SONNET] = ['claude-haiku-5-5', 'claude-sonnet-5-5'];
const good = { category: 'faq', urgency: 'normal', sentiment: 'neutral', language: 'en', confidence: 0.95, needs_human: false, reason: 'x', reply: 'Dear Anna,\n\nYes, there is free Wi-Fi in every room and in the garden.', task_title: null, knowledge_gap: false, gap_question: null };
const real = { model: config.claude.model, escalateModel: config.claude.escalateModel, warn: console.warn };

let asked; let answers; // answers: { [model]: changes to "good", or an Error }
beforeEach(() => {
  Object.assign(config.claude, { apiKey: 'test-key', model: HAIKU, escalateModel: '' });
  asked = []; answers = {};
  setClaudeClient({ beta: { messages: { create: async (body) => {
    asked.push(body.model);
    const a = answers[body.model];
    if (a instanceof Error) throw a;
    return { stop_reason: 'end_turn', model: body.model, usage: { input_tokens: 1000, output_tokens: 100 }, content: [{ type: 'text', text: JSON.stringify({ ...good, ...a }) }] };
  } } } });
});
after(() => {
  Object.assign(config.claude, { apiKey: '', model: real.model, escalateModel: real.escalateModel });
  console.warn = real.warn;
  setClaudeClient(undefined);
});

// ---- The checklist says yes to the same messages as before ----

/** mayAnswer() as it was before it returned a checklist (commit f8c1e4c), word for word. Do not change it. */
const NEVER_LOCAL = ['complaint', 'payment'];
const canBeLocal = (category, language) => !NEVER_LOCAL.includes(category) && OFFLINE_LANGUAGES.includes(language);
function oldMayAnswer({ local, text, settings, knowledge = [], examples = [], prices = [], now = new Date() }) {
  if (!canBeLocal(local.category, local.language) || NEVER_LOCAL.includes(keywordCategory(text)) || hasNegativeWords(text)) return null;
  if (local.category === 'spam') return 'it looks like spam';

  const [best] = examples;
  const limit = settings.localExampleThreshold ?? 0.8;
  if (local.source?.kind !== 'example' || local.needs_human) return null;
  const score = Math.min(best.score, contentSimilarity(text, best.example.customerMessage));
  if (score < limit) return null;
  if (buildQuote(text, prices, { now }) || findKnowledge(text, knowledge)?.handoff) return null;
  if (!sameDetails(text, best.example.customerMessage)) return null;
  if (detectLanguage(best.example.idealReply) !== local.language || namesAPerson(best.example.idealReply)) return null;
  return `matches a training example (${Math.round(Math.min(score, 1) * 100)}% similar)`;
}

const withExample = (text, over = {}) => [{ example: { ...example, ...over }, score: similarity(text, over.customerMessage ?? PARKING) }];
/** Everything except the row and the setting, which are checked by themselves below. */
const checklist = (text, examples, over = {}) => {
  const input = { channel: 'email', contact: {}, text, knowledge, examples, prices, settings: { ...settings, ...over } };
  const local = offlineAnalyze(input);
  const checks = mayAnswer({ ...input, local, row: ready, settings: { ...input.settings, localRows: [rowKey(local.category, local.language)] } });
  return { checks, failed: checks.filter((c) => c.ok === false).map((c) => c.check), old: oldMayAnswer({ ...input, local }) };
};

const TEXTS = [
  PARKING, 'Is airport parking available at the villa garden?', 'Is airport parking available for 5 nights?', 'Is airport parking available for 2 nights?',
  'Is airport parking available today?', 'Is airport parking available tomorrow?', 'Is airport parking not available at the villa?', 'The room was terrible and dirty, is parking free?',
  'Is parking free? The last driver was late', 'Can I pay the parking with a card?', 'How much are 3 surf lessons for 2 people?', 'Are drones allowed at the beach?',
  'Gibt es einen Parkplatz und ist das Zimmer mit Frühstück?', 'mata parking ekak thiyenawa da', 'Is there wifi?', 'Hello my friends', '🙏',
  'You have won the lottery, click here to claim', 'You have won the lottery, this is terrible', 'ඔබේ විවෘත වේලාවන් මොනවාද?', 'அறை இன்று கிடைக்குமா?', 'මේක හරිම නරකයි',
];
const REPLIES = [example.idealReply, 'Dear Peter,\n\nYes, parking is free.', 'ආයුබෝවන්,\n\nඔව්, වාහන නැවැත්වීම නොමිලේ.', 'வணக்கம்,\n\nஆம்'];

test('checklist: says yes to exactly the same messages as before, for every text, example, reply, type and threshold', () => {
  let [yes, no] = [0, 0];
  const same = (text, examples, over) => {
    const { checks, failed, old } = checklist(text, examples, over);
    assert.equal(allPassed(checks) ? whyLocal(checks) : null, old, JSON.stringify({ text, example: examples[0]?.example, over, failed }));
    if (old) yes += 1; else no += 1;
  };
  for (const text of TEXTS) {
    same(text, []);
    for (const customerMessage of TEXTS) {
      if (!withExample(text, { customerMessage })[0].score) { same(text, withExample(text, { customerMessage })); continue; } // no word in common
      for (const idealReply of REPLIES) same(text, withExample(text, { customerMessage, idealReply }));
      for (const category of ['lead', 'personal', 'payment', 'complaint', 'spam', '']) same(text, withExample(text, { customerMessage, category }));
      for (const localExampleThreshold of [0.6, 0.99, undefined]) same(text, withExample(text, { customerMessage }), { localExampleThreshold });
    }
  }
  assert.ok(yes > 100 && no > 1000, `both answers are tested: ${yes} yes, ${no} no`);
});

test('checklist: every check is always there, and names what is wrong', () => {
  const names = ['mode', 'seen', 'no_complaint_before', 'category', 'language', 'no_negative_words', 'spam', 'source', 'example_type', 'similarity', 'no_quote', 'no_handoff', 'same_details', 'reply_language', 'no_other_person', 'row_ready', 'row_ticked'];
  const same = (text, over) => withExample(text, { customerMessage: text, ...over }); // a perfect example, so only the rule under test fails
  const not = 'Is airport parking not available at the villa?';
  const cases = [
    [PARKING, same(PARKING), []],
    ['The room was terrible and dirty, is parking free?', undefined, ['category', 'no_negative_words', 'source']],
    ['Is parking free? The last driver was late', undefined, ['no_negative_words']],
    ['Can I pay the parking with a card?', undefined, ['category']],
    ['How much are 3 surf lessons for 2 people?', undefined, ['source', 'no_quote']],
    ['Are drones allowed at the beach?', undefined, ['no_handoff']],
    ['mata parking ekak thiyenawa da', undefined, ['language', 'reply_language']],
    [PARKING, same(PARKING, { category: 'personal' }), ['example_type']],
    [PARKING, same(PARKING, { idealReply: REPLIES[1] }), ['no_other_person']],
    [PARKING, same(PARKING, { idealReply: REPLIES[2] }), ['reply_language']],
    ['Is there wifi?', [], ['source', 'similarity']],
    [not, withExample(not), ['same_details']],
    ['You have won the lottery, click here to claim', [], []],
  ];
  for (const [text, examples = same(text), failed, over] of cases) {
    const got = checklist(text, examples, over);
    assert.deepEqual(got.checks.map((c) => c.check), names, text);
    assert.deepEqual(got.failed, failed, text);
  }
  const of = (name, text, examples, over) => checklist(text, examples, over).checks.find((c) => c.check === name);
  const garden = 'Is airport parking available at the villa garden?';
  const close = of('similarity', garden, withExample(garden), { localExampleThreshold: 0.95 });
  assert.deepEqual([close.ok, close.detail.needed, close.detail.score > 0.8 && close.detail.score < 0.95], [false, 0.95, true], 'both numbers');
  assert.deepEqual(of('no_handoff', 'Are drones allowed?', []).detail, { knowledge: 'k3' });
  assert.deepEqual(of('category', 'Can I pay the parking with a card?', same('Can I pay the parking with a card?')).detail, { category: 'payment' }, 'the type that stopped it, not the one of the example');
  assert.deepEqual(of('reply_language', PARKING, same(PARKING, { idealReply: REPLIES[2] })).detail, { reply: 'si', needed: 'en' });
  assert.deepEqual(['source', 'similarity', 'same_details'].map((n) => of(n, 'You have won the lottery', []).ok), [null, null, null], 'spam needs no example');
});

test('checklist: the setting, the row, a photo and an earlier complaint', () => {
  const input = { text: PARKING, knowledge, prices, settings, examples: withExample(PARKING), row: ready };
  const local = offlineAnalyze({ channel: 'email', contact: {}, ...input });
  const failed = (over) => mayAnswer({ ...input, local, ...over }).filter((c) => !c.ok);
  assert.deepEqual(failed({}), []);
  assert.deepEqual(failed({ row: { samples: 21, agreement: 0.9, ready: false } }), [{ check: 'row_ready', ok: false, detail: { row: 'faq:en', samples: 21, agreement: 0.9, minSamples: 30, minAgreement: 0.95 } }]);
  assert.deepEqual(failed({ row: undefined })[0].detail, { row: 'faq:en', samples: 0, agreement: null, minSamples: 30, minAgreement: 0.95 });
  assert.deepEqual(failed({ settings: { ...settings, localRows: ['faq:si'] } }), [{ check: 'row_ticked', ok: false, detail: { row: 'faq:en' } }]);
  assert.deepEqual(failed({ settings: { ...settings, localAnswering: 'shadow' } }), [{ check: 'mode', ok: false, detail: { mode: 'shadow' } }]);
  assert.deepEqual(failed({ settings: { localRows: ['faq:en'] } })[0].detail, { mode: 'shadow' }, 'shadow is the default');
  assert.deepEqual([failed({ unseen: true })[0].check, failed({ complained: true })[0].check], ['seen', 'no_complaint_before']);
});

test('the checklist is kept whoever answers, and a fault in it never stops the answer of Claude', async () => {
  const run = (over = {}, options = {}) => answerMessage({ channel: 'email', contact: { name: 'Anna' }, text: PARKING, settings: { ...settings, ...over }, knowledge, prices, examples: withExample(PARKING), businessName: 'x' }, { loadRow: async () => ready, ...options });
  const own = await run();
  assert.deepEqual([asked.length, own.call.route, own.call.trace.own.canAnswer, own.call.trace.own.example], [0, 'local', true, { id: 'e1', score: 1 }]);
  const shadow = await run({ localAnswering: 'shadow' });
  assert.deepEqual([asked.length, shadow.call.route, shadow.call.trace.own.canAnswer, shadow.call.trace.own.source], [1, 'claude', false, 'example']);
  assert.equal((await run({ localAnswering: 'off' })).call.trace, undefined);
  console.warn = () => {};
  const broken = await run({}, { loadRow: async () => { throw new Error('no database'); } });
  console.warn = real.warn;
  assert.deepEqual([broken.call.route, broken.reply, broken.call.trace.own], ['claude', good.reply, null]);
});

// ---- Facts and lessons the reply is built on ----

test('sources: the texts closest to the reply, none when nothing is close', () => {
  const ids = (reply) => sourcesOf(reply, { knowledge, examples: withExample(PARKING) }).map((s) => `${s.kind}:${s.id}`);
  assert.deepEqual(ids(good.reply), ['knowledge:k1']);
  assert.deepEqual(ids('Dear Anna,\n\nYes, parking at the villa is free for our guests.'), ['example:e1']);
  assert.deepEqual(ids('Thank you, a colleague will write to you soon.'), []);
  assert.deepEqual(ids(''), []);
  assert.deepEqual(sourcesOf('x', {}), []);
});

// ---- The steps ----

const trace = async (text, { over = {}, limits, options, channel = 'email', ...rest } = {}) => {
  const all = { ...settings, localAnswering: 'shadow', ...over };
  const examples = withExample(text).filter((x) => x.score >= 0.2);
  const analysis = await answerMessage({ channel, contact: {}, text, settings: all, knowledge, prices, examples, businessName: 'x', ...(limits && { limits }) }, { loadRow: async () => ready, ...options });
  if (options?.unseen) Object.assign(analysis, { needs_human: true, reason: 'A voice note' });
  const decision = decide({ analysis, settings: all, channel, contact: {} });
  return buildTrace({ channel, messages: [{ _id: 'm1' }], analysis, decision, settings: all, knowledge, examples, unseen: options?.unseen, ...rest });
};
const results = (t) => Object.fromEntries(t.steps.map((s) => [s.stage, [s.result, s.detail?.code].filter(Boolean).join(':')]));

test('steps: Claude answers, the own brain only compares', async () => {
  const t = await trace('Is there wifi?');
  assert.deepEqual(t.steps.map((s) => s.stage), STAGES);
  assert.deepEqual(results(t), { received: 'pass', needs_ai: 'pass', combine: 'skipped:email', own_brain: 'stop:checks', budget: 'pass', claude: 'pass', second_model: 'skipped:not_set_up', rules: 'pass', outcome: 'auto_send' });
  for (const name of ['mode', 'source', 'similarity']) assert.ok(t.steps[3].detail.failed.includes(name), name);
  assert.equal(t.steps[5].detail.model, HAIKU);
  assert.deepEqual(t.used.map((u) => u.id), ['k1']);
  assert.deepEqual(t.messages, ['m1']);
});

test('steps: the own brain answers alone, is off, or there is no Claude', async () => {
  const own = await trace(PARKING, { over: { localAnswering: 'on' } });
  assert.deepEqual([asked, own.used], [[], undefined]);
  const r = results(own);
  assert.deepEqual([r.own_brain, r.budget, r.claude, r.second_model, r.rules, r.outcome], ['exit:answered', 'skipped:not_reached', 'skipped:not_reached', 'skipped:not_reached', 'pass', 'auto_send']);
  assert.equal(results(await trace(PARKING, { over: { localAnswering: 'off' } })).own_brain, 'skipped:off');
  config.claude.apiKey = '';
  assert.equal(results(await trace(PARKING)).own_brain, 'exit:demo');
});

test('steps: the budget is used up: exit at the budget guard, and a local draft', async () => {
  config.claude.escalateModel = SONNET;
  for (const text of ['Is there wifi?', 'How much are 3 surf lessons for 2 people?']) {
    const t = await trace(text, { limits: async () => ({ stop: { code: 'budget_day', why: 'used up' }, second: false }) });
    const r = results(t);
    assert.deepEqual([r.budget, r.claude, r.second_model, r.rules, r.outcome], ['exit:budget_day', 'skipped:not_reached', 'skipped:not_reached', 'stop:backup', 'draft']);
    assert.deepEqual([asked, t.used], [[], undefined]);
  }
});

test('steps: why the second model was asked, and what came of it', async () => {
  config.claude.escalateModel = SONNET;
  const second = async (text, over) => { const t = await trace(text, over); return [results(t).claude, t.steps[6].result, t.steps[6].detail]; };
  const QUOTE = 'How much are 3 surf lessons for 2 people?';
  const paused = { limits: async () => ({ stop: null, second: false }) };
  assert.deepEqual(await second('Is there wifi?'), ['pass', 'skipped', { code: 'not_needed' }]);
  assert.deepEqual(await second(QUOTE), ['skipped:quote', 'pass', { why: 'quote', model: SONNET }]);
  assert.deepEqual(await second(QUOTE, paused), ['pass', 'stop', { why: 'quote', code: 'paused' }]);
  answers = { [HAIKU]: { confidence: 0.3 } };
  assert.deepEqual(await second('Is there wifi?'), ['pass', 'pass', { why: 'low_confidence', model: SONNET }]);
  assert.deepEqual(await second('Is there wifi?', paused), ['pass', 'stop', { why: 'low_confidence', code: 'paused' }]);
  const down = Object.assign(new Error('secret words'), { status: 529, type: 'overloaded_error' });
  console.warn = () => {};
  answers = { [HAIKU]: { category: 'complaint' }, [SONNET]: down };
  assert.deepEqual(await second('Is there wifi?'), ['pass', 'stop', { why: 'complaint', code: 'overloaded_error' }]);
  assert.deepEqual(await second(QUOTE), ['skipped:quote', 'stop', { why: 'quote', code: 'overloaded_error' }]);
  answers = { [HAIKU]: down };
  assert.deepEqual(await second('Is there wifi?'), ['stop:overloaded_error', 'skipped', { code: 'not_reached' }]);
  console.warn = real.warn;
});

test('steps: combining, skipped messages, and what the sending rules said', async () => {
  const combine = async (over) => (await trace('Is there wifi?', over)).steps[2];
  assert.deepEqual(await combine({ channel: 'whatsapp', messages: [{ _id: 'a' }, { _id: 'b' }], waited: true }), { stage: 'combine', result: 'pass', detail: { messages: 2 } });
  assert.deepEqual([(await combine({ channel: 'whatsapp', source: 'test' })).detail.code, (await combine({ channel: 'whatsapp', source: 'try' })).detail.code, (await combine({ channel: 'whatsapp' })).detail.code], ['simulator', 'try', 'off']);

  const skipped = results(buildTrace({ channel: 'email', messages: [{ _id: 'a' }], skipped: 'acknowledgement', decision: { action: 'ignore' } }));
  assert.deepEqual([skipped.needs_ai, skipped.own_brain, skipped.rules, skipped.outcome, Object.keys(skipped).length], ['exit:acknowledgement', 'skipped:not_reached', 'skipped:not_reached', 'ignore', STAGES.length]);

  const rules = async (over) => { const t = await trace('Is there wifi?', over); return [t.steps[7].result, t.steps[7].detail, t.steps[8].result]; };
  assert.deepEqual(await rules({ over: { channelModes: { email: 'draft' } } }), ['stop', { code: 'draftMode' }, 'draft']);
  assert.deepEqual(await rules({ over: { confidenceThreshold: 0.99 } }), ['stop', { code: 'lowConfidence', confidence: 0.95, needed: 0.99 }, 'draft']);
  assert.deepEqual(await rules({ options: { unseen: true } }), ['stop', { code: 'unseen' }, 'draft']);
  answers = { [HAIKU]: { needs_human: true, reason: 'The customer Anna asks something private' } };
  assert.deepEqual(await rules(), ['stop', { code: 'ai' }, 'draft'], "not Claude's own words");
  answers = { [HAIKU]: { category: 'spam', reply: '' } };
  assert.deepEqual(await rules(), ['exit', { code: 'spam' }, 'ignore']);
});

test('a record that cannot be made does not stop the message', () => {
  console.warn = () => {};
  assert.equal(buildTrace({ channel: 'email', decision: { action: 'draft' } }), undefined);
  console.warn = real.warn;
});

// ---- The whole way, against its own throw-away database ----
const uri = process.env.MONGODB_URI_TEST?.replace(/(\/[^/?]+)(\?|$)/, '$1-decision$2');
test('a reply as a lesson greets nobody by name, and warns when the name is still in it', () => {
  assert.deepEqual(lessonReply('Dear Anna,\n\nYes, it is.', 'Anna Berg'), { reply: 'Dear Guest,\n\nYes, it is.', nameLeft: false });
  assert.deepEqual(lessonReply('Dear Anna,\n\nYour room is booked, Anna.', 'Anna Berg'), { reply: 'Dear Guest,\n\nYour room is booked, Anna.', nameLeft: true });
  assert.deepEqual(lessonReply(undefined), { reply: '', nameLeft: false });
});

describe('with a database', { skip: !uri && 'set MONGODB_URI_TEST to run' }, () => {
  let server; let base; let processInbound; let flush; let stopDebounce;
  const api = async (path, { method = 'GET', body, token = 'test-token' } = {}) => {
    const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-admin-token': token }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const decision = async (id) => (await api(`/agent/decision/${id}`)).body;
  before(async () => {
    await mongoose.connect(uri);
    await mongoose.connection.dropDatabase();
    ({ processInbound } = await import('../src/services/pipeline.js'));
    ({ flush, stopDebounce } = await import('../src/services/debounce.js'));
    const { createApp } = await import('../src/app.js');
    server = createApp().listen(0);
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${server.address().port}/api`;
  });
  beforeEach(async () => {
    await Promise.all([AiCall, Contact, Conversation, KnowledgeGap, KnowledgeItem, Message, Setting, TrainingExample].map((m) => m.deleteMany()));
    await Setting.create({ key: 'global', awayEnabled: false, channelModes: { email: 'draft', whatsapp: 'draft' } });
    await KnowledgeItem.create(knowledge.map(({ _id, ...k }) => k));
    await TrainingExample.create({ customerMessage: PARKING, idealReply: example.idealReply, category: 'faq' });
  });
  after(async () => {
    config.debounceInTests = false;
    stopDebounce?.();
    server?.close(); server?.closeAllConnections();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  const mail = (text, email = 'anna@example.com') => processInbound({ channel: 'email', from: { email, name: 'Anna Berg' }, text });
  /** Every text in a saved record, without the ids and dates. */
  const strings = (x) => (typeof x === 'string' ? [x] : x && typeof x === 'object' && !(x instanceof mongoose.Types.ObjectId) && !(x instanceof Date) ? Object.values(x).flatMap(strings) : []);
  const onlyCodes = (record) => {
    const texts = strings(record);
    assert.ok(texts.length > 30);
    for (const s of texts) assert.match(s, /^[\w.:-]{1,40}$/, `only codes, no sentences: "${s}"`);
  };

  test('saved without any text, and read back with the texts', async () => {
    const { inbound, reply } = await mail('Hello, is there wifi and is breakfast included for Mrs Berg?');
    const saved = await AiCall.findOne().lean();
    assert.equal(saved.trace.steps.length, STAGES.length);
    onlyCodes(saved);

    const d = await decision(inbound._id);
    assert.deepEqual([d.tracked, d.call.route, d.call.model, d.call.confidence, d.call.costUsd > 0], [true, 'claude', HAIKU, 0.95, true]);
    assert.deepEqual([d.message.text, d.message.from, d.message.channel, d.message.count], ['Hello, is there wifi and is breakfast included for Mrs Berg?', 'Anna Berg', 'email', 1]);
    assert.deepEqual([d.reply.text, d.reply.status, d.reply.id], [good.reply, 'draft', String(reply._id)]);
    assert.deepEqual([d.used.map((u) => [u.kind, u.title]), d.usedMissing], [[['knowledge', 'Is there Wi-Fi?']], null]);
    assert.equal(d.steps.at(-1).result, 'draft');
    assert.equal(d.shadow.source, saved.shadow.source);
    assert.deepEqual(await decision(reply._id), d, 'the reply opens the same decision');

    await api(`/conversations/${d.message.conversationId}/messages/${reply._id}/approve`, { method: 'POST', body: { body: 'Dear Anna, yes to both.' } });
    const sent = (await decision(inbound._id)).reply;
    assert.deepEqual([sent.text, sent.status, sent.edited, sent.draft], ['Dear Anna, yes to both.', 'sent', true, good.reply], 'what Claude wrote stays visible');
  });

  test('the closest lesson and a fact a person confirms have their titles; deleted ones have none', async () => {
    const parking = (await mail(PARKING)).inbound;
    const drones = (await mail('Are drones allowed at the beach?', 'b@example.com')).inbound;
    const d = await decision(parking._id);
    assert.deepEqual([d.own.example.title, d.own.example.score, d.own.source], [PARKING, 1, 'example']);
    assert.deepEqual(d.own.checks.filter((c) => c.ok === false).map((c) => c.check), ['mode', 'row_ready', 'row_ticked']);
    assert.equal((await decision(drones._id)).own.checks.find((c) => c.check === 'no_handoff').detail.title, 'Are drones allowed?');
    await TrainingExample.deleteMany();
    assert.equal((await decision(parking._id)).own.example.title, null);
  });

  test('when no fact is found, it says whether the language is the reason', async () => {
    const missing = async (change, email) => {
      answers = { [HAIKU]: change };
      const d = await decision((await mail('Is there wifi?', email)).inbound._id);
      return [d.used, d.usedMissing];
    };
    assert.deepEqual(await missing({ language: 'si', reply: 'ආයුබෝවන්,\n\nඔව්, නොමිලේ ලබා ගත හැක.' }, 'c@example.com'), [[], 'language']);
    assert.deepEqual(await missing({ reply: 'Thank you, a colleague will write to you soon.' }, 'd@example.com'), [[], 'no_match']);
  });

  test('the lesson starts with the reply the customer got, without the name', async () => {
    const { inbound, reply, conversation } = await mail('Is there wifi?');
    const url = `/conversations/${conversation._id}`;
    const lesson = async (id = inbound._id) => { const { reply: text, source, messageId } = (await decision(id)).lesson; return [text, source, messageId]; };
    assert.deepEqual(await lesson(), [lessonReply(good.reply).reply, 'manual', null], 'a draft: nobody approved it yet');
    await api(`${url}/messages/${reply._id}/approve`, { method: 'POST', body: { body: 'Dear Anna, yes, free Wi-Fi.' } });
    assert.deepEqual(await lesson(), ['Dear Guest, yes, free Wi-Fi.', 'edited', String(reply._id)]);

    const second = await mail('Is there wifi in the garden?');
    await api(`${url}/messages/${second.reply._id}/reject`, { method: 'POST' });
    assert.deepEqual(await lesson(second.inbound._id), ['', 'rejected', String(second.reply._id)], 'a rejected draft is no lesson');
    await api(`${url}/reply`, { method: 'POST', body: { body: 'Hello Anna, yes, there too.' } });
    assert.deepEqual(await lesson(second.inbound._id), ['Hello, yes, there too.', 'rejected', String(second.reply._id)], 'the reply of the person');

    const third = await mail('Is there wifi on the roof?');
    await api(`${url}/messages/${third.reply._id}/reject`, { method: 'POST' });
    await mail('And on the beach?');
    await api(`${url}/reply`, { method: 'POST', body: { body: 'No, only here.' } });
    assert.equal((await lesson(third.inbound._id))[0], '', 'that reply answers the newer message');
  });

  test('the missing fact comes with every open record of the same question', async () => {
    const ask = async (question, email) => {
      answers = { [HAIKU]: { knowledge_gap: true, gap_question: question } };
      return (await mail('Do you have a gym?', email)).inbound;
    };
    const first = await ask('Is there a gym at the villa?', 'g1@example.com');
    await ask('Is there a gym at the villa?', 'g2@example.com');
    const other = await ask('Which languages do the surf teachers speak?', 'g3@example.com');
    const { gap } = await decision(first._id);
    assert.deepEqual([gap.question, gap.count, gap.ids.length], ['Is there a gym at the villa?', 2, 2]);
    assert.equal((await api('/agent/gaps/close', { method: 'POST', body: { ids: gap.ids, status: 'added' } })).body.closed, 2);
    assert.equal((await decision(first._id)).gap, null);
    assert.equal((await decision(other._id)).gap.count, 1);
  });

  test('the Simulator gives the id that opens its decision', async () => {
    const { body } = await api('/simulate', { method: 'POST', body: { channel: 'whatsapp', phone: '94770000009', name: 'Nimal', text: 'Is there wifi?' } });
    const d = await decision(body.messageId);
    assert.deepEqual([d.message.text, d.call.source, d.reply.id], ['Is there wifi?', 'test', body.reply._id]);
  });

  test('WhatsApp messages that were answered together open the same decision', async () => {
    config.debounceInTests = true;
    await Setting.updateOne({ key: 'global' }, { whatsappDebounceSeconds: 60 });
    const wa = (text, externalId) => processInbound({ channel: 'whatsapp', from: { phone: '94770000001', name: 'Nimal' }, text, externalId, externalThreadId: 'w1' });
    const first = (await wa('Hello', 'w1')).inbound;
    const last = (await wa('Is there wifi?', 'w2')).inbound;
    const waiting = await decision(first._id);
    assert.deepEqual([waiting.message.waiting, waiting.tracked, waiting.call], [true, false, null]);
    await Message.updateMany({ pendingUntil: { $ne: null } }, { pendingUntil: new Date(Date.now() - 1000) });
    await flush(first.conversation);
    for (const id of [first._id, last._id]) {
      const d = await decision(id);
      assert.deepEqual([d.message.text, d.message.count, d.reply.text, d.message.waiting], ['Hello\nIs there wifi?', 2, good.reply, false]);
      assert.deepEqual(d.steps[2], { stage: 'combine', result: 'pass', detail: { messages: 2 } });
    }
    config.debounceInTests = false;
  });

  test('a skipped message, an old record, no record, and bad ids', async () => {
    const { inbound, reply, conversation } = await mail('Is there wifi?');
    await api(`/conversations/${conversation._id}/messages/${reply._id}/approve`, { method: 'POST', body: {} });
    const thanks = (await mail('Ok, thank you')).inbound;
    const skipped = await decision(thanks._id);
    assert.equal(skipped.usedMissing, null, 'Claude did not answer, so there is nothing to find');
    assert.deepEqual([skipped.tracked, skipped.call.route, skipped.steps[1].detail.code, skipped.reply, skipped.own], [true, 'skipped', 'acknowledgement', null, null]);

    await AiCall.updateOne({ message: inbound._id }, { $unset: { trace: 1 } });
    const old = await decision(inbound._id);
    assert.deepEqual([old.tracked, old.steps, old.own, old.call.route, old.reply.text], [false, [], null, 'claude', good.reply]);
    await AiCall.deleteMany();
    const none = await decision(inbound._id);
    assert.deepEqual([none.tracked, none.call, none.message.text], [false, null, 'Is there wifi?']);

    assert.deepEqual([(await api('/agent/decision/nonsense')).status, (await api(`/agent/decision/${new mongoose.Types.ObjectId()}`)).status, (await api(`/agent/decision/${inbound._id}`, { token: 'wrong' })).status], [400, 404, 401]);
  });

  test('Try it gives the decision with its answer, and saves no text', async () => {
    const { body } = await api('/agent/try', { method: 'POST', body: { text: PARKING, channel: 'whatsapp' } });
    assert.deepEqual([body.how.tracked, body.how.own.example.title, body.how.steps[2].detail.code, body.how.call.source], [true, PARKING, 'try', 'try']);
    assert.deepEqual([body.how.lesson.reply, body.how.lesson.messageId, body.how.gap], [lessonReply(body.analysis.reply).reply, null, null]);
    onlyCodes(await AiCall.findOne().lean());
  });
});
