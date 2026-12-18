/**
 * Live prices (services/priceSync.js) and the knowledge matching that sends "packages" questions to them.
 * The database part runs only when MONGODB_URI_TEST is set; it uses its own database (<name>-prices).
 */
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

const OVERVIEW = 'All packages and prices (overview)';
const PRICES_URL = 'https://booking.example.test/api/v1/packages';
process.env.PRICES_URL = PRICES_URL;
process.env.ADMIN_TOKEN = 'test-token';
process.env.ANTHROPIC_API_KEY = '';
process.env.NODE_ENV = 'test';

const { normalizePackages, formatPrice, expandPrices, buildOverview, priceTokens } = await import('../src/services/priceSync.js');
const { findKnowledge } = await import('../src/services/ai.js');

const PACKAGES = {
  ok: true,
  data: [
    { id: 'surf-relax', category: 'Surf + Stay', name: 'SURF RELAX', rate: 55, unit: 'per night', minNights: 3, strapline: 'Surf, relax and explore', includes: ['1 surf lesson per day', 'Accommodation & breakfast'] },
    { id: 'surf-intense', category: 'Surf + Stay', name: 'SURF INTENSE', rate: 45, unit: 'per night', minNights: 3, strapline: 'Make good progress quickly', includes: ['1 surf lesson per day'] },
    { id: 'lesson-packs', category: 'Surf only', name: 'SURF LESSONS', rate: 15, unit: 'per lesson', strapline: '1, 3, 5, 7 or 10 lesson packs', includes: ['1 lesson', '3 lessons', '10 lessons', 'Take 1 or 2 lessons a day'] },
    { id: 'board-rental', category: 'Board rental', name: 'BOARD RENTAL', rate: 2.5, unit: 'per board, per hour', includes: [] },
    { id: 'room-only', category: 'Room only', name: 'ROOM AT THE VILLA', rate: 0, unit: '', includes: ['Private double rooms'] },
  ],
};

describe('price list', () => {
  const items = normalizePackages(PACKAGES);

  test('keeps valid packages and drops broken ones', () => {
    const list = normalizePackages({ ok: true, data: [...PACKAGES.data, { id: 'bad id!', name: 'X', rate: 5 }, { id: 'no-rate', name: 'Y', rate: 'abc' }, { id: 'surf-relax', name: 'dup', rate: 1 }] });
    assert.deepEqual(list.map((i) => i.id), ['surf-relax', 'surf-intense', 'lesson-packs', 'board-rental', 'room-only']);
    assert.throws(() => normalizePackages({ ok: true, data: [] }), /no usable packages/);
    assert.throws(() => normalizePackages({ message: 'error' }), /no "data" list/);
    assert.throws(() => normalizePackages({ ok: false, data: PACKAGES.data }), /ok:false/);
  });

  test('formats prices, with "price on request" for rate 0', () => {
    assert.equal(formatPrice(items[0]), '$55 per night');
    assert.equal(formatPrice(items[3]), '$2.50 per board, per hour');
    assert.equal(formatPrice(items[4]), 'price on request');
  });

  test('fills price tokens from the live list', () => {
    const text = 'Relax {{price:surf-relax}}, intense {{rate:surf-intense}}, 2 people 5 nights {{rate:surf-intense*10}}, {{ RATE : Lesson-Packs }}, room {{price:room-only}}, typo {{price:surf-relx}}.';
    assert.equal(expandPrices(text, items), 'Relax $55 per night, intense $45, 2 people 5 nights $450, $15, room price on request, typo price on request.');
    assert.equal(expandPrices('No tokens, $35.', items), 'No tokens, $35.');
    assert.deepEqual(priceTokens(text), ['surf-relax', 'surf-intense', 'surf-intense', 'lesson-packs', 'room-only', 'surf-relx']);
  });

  test('builds an overview grouped by category, without repeating the strapline', () => {
    const text = buildOverview(items);
    assert.match(text, /\n\nSURF \+ STAY \(minimum 3 nights\)\n- SURF RELAX: \$55 per night\n {2}Surf, relax and explore\n {2}1 surf lesson per day · Accommodation & breakfast\n- SURF INTENSE/);
    assert.match(text, /- SURF LESSONS: \$15 per lesson\n {2}1, 3, 5, 7 or 10 lesson packs\n {2}Take 1 or 2 lessons a day\n/);
    assert.match(text, /\n\nROOM ONLY\n- ROOM AT THE VILLA: price on request\n/);
    assert.doesNotMatch(text, /3 lessons/);
    // One package named like its section: no separate heading.
    assert.match(text, /\n\n- BOARD RENTAL: \$2\.50 per board, per hour\n/);
    assert.doesNotMatch(text, /^BOARD RENTAL$/m);
  });
});

describe('knowledge matching', () => {
  const kb = [
    { title: 'Surf lessons: price and lesson packs', tags: ['lesson', 'lessons', 'cost', 'lesson pack', 'lesson packs'], content: 'Lessons are $15. Book a pack of 1, 3, 5, 7 or 10 lessons.' },
    { title: 'Surf and stay packages', tags: ['stay', 'accommodation', 'surf camp', 'stay package', 'surf camp package'], content: 'Our surf + stay packages include a room and breakfast.' },
    { title: OVERVIEW, tags: ['all packages', 'packages', 'package', 'price list', 'prices'], content: 'Here is a summary of all our packages and prices.' },
    // Unrelated items, as in a real knowledge base (word rarity is measured across all items).
    { title: 'Opening hours and location', tags: ['hours', 'open', 'location'], content: 'We are open every day from 6am to 6pm on Weligama Bay.' },
    { title: 'Surfboard rental', tags: ['rent', 'rental', 'board'], content: 'Boards are $2 per hour.' },
    { title: 'Beach cleans', tags: ['eco', 'plastic', 'beach clean'], content: 'We clean the beach every week.' },
    { title: 'Children', tags: ['child', 'kids', 'age'], content: 'Children from 6 years can join.' },
  ];
  const pick = (q) => findKnowledge(q, kb)?.title;

  test('"packages" no longer matches the lessons item through the word "pack"', () => {
    assert.equal(pick('hey give me you all packages'), OVERVIEW);
    assert.equal(pick('What packages do you have?'), OVERVIEW);
    assert.equal(pick('send me your price list'), OVERVIEW);
  });

  test('specific questions still find their own item', () => {
    assert.equal(pick('How much is a surf lesson?'), 'Surf lessons: price and lesson packs');
    assert.equal(pick('do you have a surf camp package with accommodation'), 'Surf and stay packages');
    assert.equal(pick('can I buy a lesson pack'), 'Surf lessons: price and lesson packs');
  });
});

const uri = process.env.MONGODB_URI_TEST;
const skip = !uri && 'set MONGODB_URI_TEST to run';

describe('live price sync (database)', { skip }, () => {
  let server;
  let base;
  let mode = 'ok';
  let packages = PACKAGES;
  const realFetch = globalThis.fetch;
  const h = { 'content-type': 'application/json', 'x-admin-token': 'test-token' };
  const call = async (method, path, body) => {
    const res = await realFetch(base + path, { method, headers: h, body: body && JSON.stringify(body) });
    return { status: res.status, data: res.status === 204 ? null : await res.json() };
  };
  let models;
  let sync;

  before(async () => {
    // The booking system is faked: only PRICES_URL is answered here, everything else goes to the network as usual.
    globalThis.fetch = async (url, opts) => {
      if (String(url) !== PRICES_URL) return realFetch(url, opts);
      if (mode === 'down') return new Response('oops', { status: 500 });
      return new Response(JSON.stringify(packages), { status: 200, headers: { 'content-type': 'application/json' } });
    };
    models = await import('../src/models/index.js');
    sync = await import('../src/services/priceSync.js');
    const { createApp } = await import('../src/app.js');
    await mongoose.connect(uri.replace(/\/([^/?]+)(\?|$)/, '/$1-prices$2'));
    await mongoose.connection.dropDatabase();
    sync.resetPriceCache();
    await models.Setting.create({ key: 'global' });
    await models.KnowledgeItem.create({ title: 'Surf and stay', tags: ['stay'], content: 'SURF RELAX is {{price:surf-relax}}.' });
    await models.TrainingExample.create({ customerMessage: 'How much is the relax package?', idealReply: 'Dear Guest,\n\nSURF RELAX is {{price:surf-relax}}.' });
    server = createApp().listen(0);
    base = `http://127.0.0.1:${server.address().port}/api`;
  });

  after(async () => {
    globalThis.fetch = realFetch;
    server?.close();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  test('a sync saves the prices and builds the overview item', async () => {
    const status = await sync.syncPrices();
    assert.equal(status.error, null);
    assert.equal(status.items.length, 5);
    const overview = await models.KnowledgeItem.findOne({ source: sync.PRICE_SOURCE }).lean();
    assert.equal(overview.title, OVERVIEW);
    assert.ok(overview.active);
    assert.match(overview.content, /SURF RELAX: \$55 per night/);
    assert.ok(overview.tags.includes('all packages'));
  });

  test('the agent reads knowledge and examples with live prices filled in', async () => {
    const { knowledge, examples } = await sync.loadAgentKnowledge();
    assert.equal(knowledge.find((k) => k.title === 'Surf and stay').content, 'SURF RELAX is $55 per night.');
    assert.match(examples[0].idealReply, /SURF RELAX is \$55 per night\./);
    // The stored text keeps its token.
    assert.match((await models.KnowledgeItem.findOne({ title: 'Surf and stay' })).content, /\{\{price:surf-relax\}\}/);
  });

  test('"give me all your packages" is answered from the live overview', async () => {
    const { data } = await call('POST', '/agent/try', { text: 'hey give me you all packages', channel: 'email' });
    assert.match(data.analysis.reason, /All packages and prices/);
    assert.match(data.analysis.reply, /^Dear Guest,\n\n/);
    assert.match(data.analysis.reply, /SURF RELAX: \$55 per night/);
    assert.match(data.analysis.reply, /SURF LESSONS: \$15 per lesson/);
  });

  test('a failed fetch keeps the last good prices', async () => {
    mode = 'down';
    const status = await sync.syncPrices();
    mode = 'ok';
    assert.match(status.error, /HTTP 500/);
    assert.equal(status.items.length, 5);
    const { knowledge } = await sync.loadAgentKnowledge();
    assert.equal(knowledge.find((k) => k.title === 'Surf and stay').content, 'SURF RELAX is $55 per night.');
  });

  test('a price change in the booking system reaches the overview and every token; team tags stay', async () => {
    const overview = await models.KnowledgeItem.findOne({ source: sync.PRICE_SOURCE });
    const put = await call('PUT', `/knowledge/${overview._id}`, { title: 'Hacked', content: 'Hacked', tags: [...overview.tags, 'our offers'], active: true });
    assert.equal(put.status, 200);
    assert.equal(put.data.title, OVERVIEW, 'the overview text cannot be edited by hand');
    packages = { ok: true, data: PACKAGES.data.map((p) => (p.id === 'surf-relax' ? { ...p, rate: 35 } : p)) };
    const status = await sync.syncPrices();
    assert.equal(status.error, null);
    const after = await models.KnowledgeItem.findOne({ source: sync.PRICE_SOURCE }).lean();
    assert.match(after.content, /SURF RELAX: \$35 per night/);
    assert.ok(after.tags.includes('our offers'));
    const { knowledge } = await sync.loadAgentKnowledge();
    assert.equal(knowledge.find((k) => k.title === 'Surf and stay').content, 'SURF RELAX is $35 per night.');
  });

  test('the API shows previews, the price status, and refuses unknown price ids', async () => {
    const list = await call('GET', '/knowledge');
    assert.equal(list.data.find((k) => k.title === 'Surf and stay').preview, 'SURF RELAX is $35 per night.');
    assert.equal(list.data.find((k) => k.source === sync.PRICE_SOURCE).preview, null);
    const status = await call('GET', '/knowledge/prices');
    assert.equal(status.data.enabled, true);
    assert.equal(status.data.items.length, 5);
    const synced = await call('POST', '/knowledge/prices/sync');
    assert.equal(synced.status, 200);
    assert.ok(synced.data.fetchedAt);

    const bad = await call('POST', '/knowledge', { title: 'Typo', content: 'Relax is {{price:surf-relx}}.', tags: [] });
    assert.equal(bad.status, 400);
    assert.match(bad.data.error, /Unknown price id: surf-relx\. Use one of: surf-relax/);
    const good = await call('POST', '/knowledge', { title: 'Intense', content: 'Intense is {{price:surf-intense}}.', tags: [] });
    assert.equal(good.status, 201);
    // Section and "a team member confirms" are saved; repeated tags are dropped
    const faq = await call('POST', '/knowledge', { title: 'Deposit?', content: 'Our team will confirm this for you.', tags: ['deposit', 'Deposit', 'pay upfront', ''], section: 'Booking, payment and changes', handoff: true });
    assert.equal(faq.status, 201);
    assert.deepEqual(faq.data.tags, ['deposit', 'pay upfront']);
    assert.equal(faq.data.section, 'Booking, payment and changes');
    assert.equal(faq.data.handoff, true);
    const badExample = await call('POST', '/agent/examples', { customerMessage: 'Price?', idealReply: 'It is {{rate:nope}}.' });
    assert.equal(badExample.status, 400);
    const examples = await call('GET', '/agent/examples');
    assert.match(examples.data[0].preview, /SURF RELAX is \$35 per night\./);
  });
});
