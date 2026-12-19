/**
 * The Surfer: its knowledge pack, and that nothing of the earlier business can reach a reply.
 * The database part runs only when MONGODB_URI_TEST is set; it uses its own database (<name>-surfer).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import mongoose from 'mongoose';
import { config } from '../src/config.js';
import { analyzeMessage, setClaudeClient } from '../src/services/ai.js';
import { renderEmail } from '../src/services/emailTemplate.js';
import { buildQuote } from '../src/services/quote.js';

const pack = JSON.parse(fs.readFileSync(new URL('../data/the-surfer-knowledge.json', import.meta.url), 'utf8'));
const byTitle = (title) => pack.items.find((i) => i.title === title);
const allFacts = pack.items.map((i) => i.content).join('\n');
// Names, contacts and prices of the earlier business. "$" alone is enough: The Surfer has prices in EUR only.
const OLD = /freedom|surf relax|surf intense|986\s?4839|\$\s?\d/i;
// The old price list, as it is saved in a database that once had PRICES_URL on.
const OLD_PRICES = [
  { id: 'surf-relax', category: 'Surf + Stay', name: 'SURF RELAX', rate: 55, unit: 'per night', kind: 'per-night', minNights: 3, level: 'Beginner & Intermediate', includes: [] },
  { id: 'lesson-packs', category: 'Surf only', name: 'SURF LESSONS', rate: 15, unit: 'per lesson', kind: 'per-lesson', level: 'All levels', includes: [] },
];
const QUESTIONS = [
  'How much is it for 2 people for 5 nights?', 'Please send me all your packages and prices', 'I want surf lessons for 3 days, we are 2 beginners',
  'How much is one surf lesson?', 'Surf and stay for 7 nights for 2 adults, what is the total price?', 'What is the cheapest option?',
  'Do you have SURF RELAX?', 'Prices for Beach Camp please', 'How much is TS2 camp?', 'Board rental price per hour?', 'Can I get a discount?',
  'Was kostet eine Woche Surfcamp für 2 Personen?', 'mata dawas 5kata kiyada?', 'සතියකට කීයද?', 'ஒரு வாரத்திற்கு எவ்வளவு?',
];
const settings = { tone: 'Warm', defaultLanguage: 'en', businessHours: { timezone: 'Asia/Colombo' }, emailBranding: {}, channelModes: {}, autoSendCategories: [] };
const real = { url: config.prices.url, key: config.claude.apiKey };
const uri = process.env.MONGODB_URI_TEST?.replace(/(\/[^/?]+)(\?|$)/, '$1-surfer$2');
const skip = !uri && 'set MONGODB_URI_TEST to run';
let server;
const call = async (path) => (await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, { headers: { 'x-admin-token': config.adminToken } })).json();

before(async () => {
  config.prices.url = '';
  if (skip) return;
  const { createApp } = await import('../src/app.js');
  await mongoose.connect(uri);
  await mongoose.connection.dropDatabase();
  server = createApp().listen(0);
});
after(async () => {
  config.prices.url = real.url;
  config.claude.apiKey = real.key;
  setClaudeClient(undefined);
  if (skip) return;
  server.close();
  await mongoose.connection.dropDatabase();
  await mongoose.disconnect();
});

/** Every price in a reply must be in the facts, and nothing of the old business. */
const checkReply = (reply, question) => {
  assert.doesNotMatch(reply, OLD, question);
  for (const [, n] of reply.matchAll(/(\d[\d,.]*)\s?(?:EUR|€)/g)) assert.ok(allFacts.includes(n), `${question}: ${n}`);
};

test('the pack: 39 facts within the limits of the Knowledge page, and the four approved corrections', () => {
  assert.equal(pack.source, 'website-thesurfer');
  assert.equal(pack.items.length, 39);
  assert.equal(new Set(pack.items.map((i) => i.title)).size, 39, 'no title twice');
  for (const i of pack.items) assert.ok(i.title.length <= 200 && i.content.length <= 5000 && i.tags.length <= 20 && i.section && typeof i.handoff === 'boolean', i.title);
  assert.doesNotMatch(JSON.stringify(pack), OLD);

  assert.doesNotMatch(byTitle('Soul Surfer Camp').content, /up to 6/);
  assert.match(byTitle('Cancellation and refunds').content, /20 December to 5 January are not refundable/);
  assert.match(byTitle('Deposit and prepayment').content, /^A 25% prepayment secures your booking; in some high-season periods we may ask for 25% to 100% before check-in\. It is refundable if you cancel more than 30 days before check-in, except in high season and for stays from 20 December to 5 January\./);
  for (const title of ['Cancellation and refunds', 'Deposit and prepayment', 'The Surfer SurfStyle Camp in Morocco']) assert.equal(byTitle(title).handoff, true, title);
  assert.equal(pack.websiteConflicts.length, 9, '4 from the website check, 4 corrections and the prepayment in high season');
});

test('without a price list the quote builder does nothing', () => {
  for (const q of QUESTIONS) {
    assert.equal(buildQuote(q, []), null, q);
    assert.equal(buildQuote(q), null, q);
  }
  assert.ok(QUESTIONS.some((q) => buildQuote(q, OLD_PRICES)), 'with the old list these questions did get a quote');
});

test('Claude is never shown anything of the old business', async () => {
  const sent = [];
  config.claude.apiKey = 'test-key';
  const answer = { category: 'faq', urgency: 'normal', sentiment: 'neutral', language: 'en', confidence: 0.9, needs_human: false, reason: 'x', reply: 'Hello', task_title: null, knowledge_gap: false, gap_question: null };
  setClaudeClient({ beta: { messages: { create: async (body) => { sent.push(JSON.stringify([body.system, body.messages])); return { stop_reason: 'end_turn', model: body.model, content: [{ type: 'text', text: JSON.stringify(answer) }] }; } } } });
  for (const channel of ['email', 'whatsapp']) for (const text of QUESTIONS.filter((q) => !OLD.test(q))) await analyzeMessage({ channel, contact: { name: 'Anna' }, text, settings, knowledge: pack.items, businessName: 'The Surfer' });
  config.claude.apiKey = '';
  assert.equal(sent.length, 2 * (QUESTIONS.length - 1));
  for (const s of sent) assert.doesNotMatch(s, OLD);
});

test('the email: The Surfer logo keeps its shape, EUR prices become cards with the booking button', () => {
  const branding = { enabled: true, brandName: 'The Surfer', logoUrl: 'https://www.thesurferweligama.com/logo.png', brandColor: '#0a67b3', accentColor: '#0a67b3', signOff: 'Kind regards,', signatureName: 'The Surfer Team', bookingUrl: 'https://www.thesurferweligama.com/book-now' };
  for (const [price, shown] of [['390 EUR', '390 EUR'], ['EUR 390', 'EUR 390'], ['390€', '390€'], ['390 €', '390 €'], ['€ 390', '€390'], ['from 290 EUR', 'from 290 EUR']]) {
    const { html } = renderEmail({ body: `Dear Anna,\n\nBEACH CAMP\n- Dormitory bed: ${price} per person`, branding });
    assert.ok(html.includes(`>${shown}</div>`), price);
    assert.ok(html.includes('href="https://www.thesurferweligama.com/book-now"'), price);
    assert.match(html, /logo\.png" height="52"[^>]*width:auto/);
  }
});

test('database: the import can run again without doubles and keeps the changes of the team', { skip }, async () => {
  const { importKnowledge } = await import('../src/services/knowledgeImport.js');
  const { KnowledgeItem } = await import('../src/models/index.js');
  assert.deepEqual(await importKnowledge(pack), { added: 39, kept: 0, conflicts: 9 });
  await KnowledgeItem.updateOne({ title: 'Payment methods' }, { content: 'Confirmed by the owner.', handoff: false });
  assert.deepEqual(await importKnowledge(pack), { added: 0, kept: 39, conflicts: 9 });
  const items = await call('/knowledge');
  assert.equal(items.length, 39);
  assert.ok(items.every((i) => i.source === 'website-thesurfer' && i.active));
  assert.equal(items.filter((i) => i.handoff).length, pack.items.filter((i) => i.handoff).length - 1);
  assert.equal(items.find((i) => i.title === 'Payment methods').content, 'Confirmed by the owner.');
  assert.deepEqual(await call('/knowledge/conflicts'), pack.websiteConflicts);
});

test('database: an old saved price list is not used when PRICES_URL is empty, so no old price is in any reply', { skip }, async () => {
  const { Setting } = await import('../src/models/index.js');
  const { loadAgentKnowledge, resetPriceCache, startPriceSync } = await import('../src/services/priceSync.js');
  await Setting.updateOne({ key: 'global' }, { $set: { livePrices: { url: 'https://old.example.test', fetchedAt: new Date(), items: OLD_PRICES } } }, { upsert: true });
  resetPriceCache();
  startPriceSync();
  const { knowledge, examples, prices } = await loadAgentKnowledge();
  assert.equal(knowledge.length, 39);
  assert.deepEqual(prices, []);
  for (const channel of ['email', 'whatsapp']) for (const text of QUESTIONS) {
    const a = await analyzeMessage({ channel, contact: { name: 'Anna' }, text, settings, knowledge, examples, prices, businessName: 'The Surfer' });
    checkReply(a.reply, text);
  }
  resetPriceCache();
});
