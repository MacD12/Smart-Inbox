import { config, isDemoAI } from '../config.js';
import { AiCall, AuditLog, Setting } from '../models/index.js';
import { accountStop } from './claudeGate.js';
import { bus } from './events.js';

/** The AI budget: what was spent today and this month, and what is still allowed. */

const WARN = 0.8;
const reached = (share, level) => share >= level - 1e-9; // 2.4 / 3 is 0.7999999999999999

/** USD spent today and this month in the business time zone. unknown = calls this month to a model without a price. */
export async function aiSpend({ timeZone = 'UTC', now = new Date() } = {}) {
  const day = (date) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(date);
  const today = day(now);
  const rows = await AiCall.aggregate([
    { $match: { createdAt: { $gte: new Date(now.getTime() - 33 * 864e5) } } },
    { $group: {
      _id: { $dateToString: { date: '$createdAt', format: '%Y-%m-%d', timezone: timeZone } },
      usd: { $sum: '$costUsd' },
      unknown: { $sum: { $cond: [{ $eq: ['$costUsd', null] }, 1, 0] } },
    } },
  ]);
  const month = rows.filter((r) => r._id.startsWith(today.slice(0, 7)));
  return {
    today,
    day: rows.find((r) => r._id === today)?.usd ?? 0,
    month: month.reduce((n, r) => n + r.usd, 0),
    unknown: month.reduce((n, r) => n + r.unknown, 0),
  };
}

/** Both budgets: { periods, stop, warning }. stop = the one that is used up, warning = the one above 80%. 0 = no Claude at all. */
export function budgetState(spend, settings) {
  const periods = [
    { period: 'month', usd: spend.month, budget: settings?.monthlyAiBudgetUsd ?? 50 },
    { period: 'day', usd: spend.day, budget: settings?.dailyAiBudgetUsd ?? 3 },
  ].map((p) => ({ ...p, share: p.budget > 0 ? p.usd / p.budget : 1 }));
  const stop = periods.find((p) => reached(p.share, 1)) ?? null;
  return { periods, stop, warning: stop ? null : periods.find((p) => reached(p.share, WARN)) ?? null };
}

async function load(now) {
  const settings = await Setting.get();
  const spend = await aiSpend({ timeZone: settings.businessHours?.timezone || 'UTC', now });
  return { settings, spend, ...budgetState(spend, settings) };
}

/** What is allowed right now, asked before every Claude call (see throughGate). second = may the second model be used? */
export async function aiLimits(now = new Date()) {
  const { stop, warning } = await load(now);
  const used = stop && `$${stop.usd.toFixed(2)} of $${stop.budget.toFixed(2)}`;
  return {
    stop: stop && { code: `budget_${stop.period}`, why: `The AI budget for ${stop.period === 'day' ? 'today' : 'this month'} is used up (${used}), so Claude was not asked.` },
    second: !stop && !warning,
  };
}

/** For the banner and the Settings page. */
export async function aiStatus(now = new Date()) {
  const { spend, periods, stop, warning } = await load(now);
  const account = accountStop();
  return {
    demo: isDemoAI(),
    stop: isDemoAI() ? null : account ? { kind: 'account', ...account } : stop && { kind: 'budget', ...stop },
    warning: isDemoAI() ? null : warning,
    hasSecond: Boolean(config.claude.escalateModel && config.claude.escalateModel !== config.claude.model),
    periods, unknown: spend.unknown,
  };
}

const alerted = new Set();
let shown = ''; // what the dashboard was told last
/** After a paid call or a changed budget: alert once when 80% or 100% is reached, and update the banner when it changes. */
export async function checkBudget(now = new Date()) {
  const { spend, periods, stop, warning } = await load(now);
  for (const p of periods) {
    const level = reached(p.share, 1) ? 100 : reached(p.share, WARN) ? 80 : 0;
    if (!level) continue;
    // Once per period and level, also after a restart; a changed budget counts as new.
    const key = `${p.period}:${p.period === 'day' ? spend.today : spend.today.slice(0, 7)}:${level}:${p.budget}`;
    if (alerted.has(key)) continue;
    alerted.add(key);
    if (await AuditLog.exists({ action: 'ai.budget_alert', 'details.key': key })) continue;
    await AuditLog.create({ action: 'ai.budget_alert', details: { key, period: p.period, level, usd: p.usd, budget: p.budget } });
    bus.emit('alert', { kind: 'budget', period: p.period, level });
  }
  const state = stop ?? warning ? `${stop ? 'stop' : 'warning'}:${(stop ?? warning).period}:${(stop ?? warning).budget}` : '';
  if (state !== shown) bus.emit('ai.status');
  shown = state;
}
/** Tests: forget what was said in this process, like a restart. */
export const forgetAlerts = () => { alerted.clear(); shown = ''; };
