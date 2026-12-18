/** The Workload panel: who answered, the cost per day and per answer, and the month against the budget. Never calls the real Claude. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

process.env.ADMIN_TOKEN = 'test-token';
process.env.NODE_ENV = 'test';
const { computeWorkload } = await import('../src/services/workload.js');
const { AiCall, Setting } = await import('../src/models/index.js');

const now = new Date('2026-12-19T08:00:00Z');
const call = (route, over = {}) => ({ route, source: 'inbound', decision: 'draft', costUsd: 0, createdAt: now, ...over });
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

test('workload: every message is counted once per day, by who answered it', () => {
  const w = computeWorkload({ days: 7, now, calls: [
    call('claude', { costUsd: 0.01, decision: 'auto_send' }), call('claude_escalated', { costUsd: 0.03 }), call('local'), call('fallback'),
    call('skipped', { decision: 'ignore' }), call('claude', { source: 'test', costUsd: 0.02 }),
    call('claude', { costUsd: 0.01, createdAt: new Date('2026-12-17T08:00:00Z') }), call('claude', { createdAt: new Date('2026-12-01T08:00:00Z'), costUsd: 9 }),
  ] });
  assert.deepEqual(w.daily.map((d) => d.date), ['2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19']);
  const today = w.daily.at(-1);
  assert.deepEqual([today.claude, today.claude_escalated, today.local, today.fallback, today.skipped, today.messages, today.answered], [2, 1, 1, 1, 1, 6, 5]);
  close(today.usd, 0.06);
  close(today.usdPerAnswer, 0.012);
  assert.deepEqual([w.daily[4].claude, w.daily[5].messages, w.daily[5].usdPerAnswer], [1, 0, null], 'a day without answers has no cost per answer, not $0');
  assert.equal(w.totals.messages, 7, 'calls from before the period do not count');
});

test('workload: "Try it" and ideas are in the cost per day, but they are not messages', () => {
  const w = computeWorkload({ days: 7, now, calls: [call('claude', { costUsd: 0.01 }), call('claude', { source: 'try', costUsd: 0.02 }), call('claude', { source: 'ideas', decision: undefined, costUsd: 0.04 })] });
  assert.equal(w.totals.messages, 1);
  close(w.totals.usd, 0.07);
  close(w.totals.usdPerAnswer, 0.01);
});

test('workload: spam is not an answer, but its cost belongs to the answers; an unknown price is reported', () => {
  const w = computeWorkload({ days: 7, now, calls: [call('claude', { costUsd: 0.01 }), call('claude', { decision: 'ignore', costUsd: 0.01 }), call('claude', { costUsd: null })] });
  assert.deepEqual([w.totals.messages, w.totals.answered, w.unknown], [3, 2, 1]);
  close(w.totals.usdPerAnswer, 0.01);
});

test('workload: a day begins at midnight in the business time zone', () => {
  const late = call('claude', { createdAt: new Date('2026-12-18T19:00:00Z') }); // 00:30 on the 19th in Colombo
  const on = (timeZone) => computeWorkload({ days: 7, now, timeZone, calls: [late] }).daily.find((d) => d.claude).date;
  assert.deepEqual([on('Asia/Colombo'), on('UTC')], ['2026-12-19', '2026-12-18']);
});

const uri = process.env.MONGODB_URI_TEST?.replace(/(\/[^/?]+)(\?|$)/, '$1-workload$2');
test('API: the panel and the budget use the same costs', { skip: !uri && 'set MONGODB_URI_TEST to run' }, async () => {
  await mongoose.connect(uri);
  await mongoose.connection.dropDatabase();
  const { createApp } = await import('../src/app.js');
  const server = createApp().listen(0);
  try {
    await new Promise((r) => server.once('listening', r));
    await Setting.create({ key: 'global', monthlyAiBudgetUsd: 10 });
    await AiCall.create([{ route: 'claude', decision: 'draft', costUsd: 1 }, { route: 'claude', source: 'ideas', costUsd: 2 }, { route: 'skipped', decision: 'ignore' }]);
    const get = async (path, token = 'test-token') => fetch(`http://127.0.0.1:${server.address().port}/api/agent/workload${path}`, { headers: { 'x-admin-token': token } });
    const w = await (await get('?days=7')).json();
    const month = w.periods.find((p) => p.period === 'month');
    assert.deepEqual([w.days, w.daily.length, w.totals.claude, w.totals.skipped, w.totals.usd, w.totals.usdPerAnswer], [7, 7, 1, 1, 3, 1]);
    assert.deepEqual([month.usd, month.budget, month.share], [3, 10, 0.3]);
    assert.equal((await (await get('?days=5')).json()).days, 30, 'an unknown period becomes 30 days');
    assert.equal((await get('', 'wrong')).status, 401);
  } finally {
    server.close(); server.closeAllConnections();
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
