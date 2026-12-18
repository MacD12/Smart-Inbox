import { config } from '../config.js';
import { costWithoutCache } from './aiCalls.js';
import { dayKey } from './training.js';

/** Does the prompt cache save money? Worked out from the saved AI calls (Agent page, "Prompt cache"). */

const TTL_MS = { '5m': 5 * 60_000, '1h': 60 * 60_000 };
export const MIN_CALLS = 20; // with fewer calls the answer is only luck

/**
 * The share of calls that must find the cache before it pays for itself. A call that misses pays extra to write the
 * cache; a call that finds it saves the difference between a normal and a cached token. null = no price known.
 */
export function neededRate(price, ttl) {
  if (!price) return null;
  const write = ttl === '5m' ? price.cacheWrite5m : price.cacheWrite1h;
  return (write - price.input) / (write - price.cacheRead);
}

/**
 * calls: AiCall records in any order. A decision that asked two models counts as two calls.
 * hitRate = tokens read from the cache / all input tokens.
 * soonRate = calls that came within the cache time after the one before, to the same model. It can be measured with
 * the cache off, so it also tells whether switching the cache on would pay.
 */
export function computeCache({ calls, settings = {}, days = 30, now = new Date(), timeZone = 'UTC', claude = config.claude }) {
  const ttl = settings.cacheTtl ?? '1h';
  const used = calls
    .flatMap((c) => (c.attempts?.length ? c.attempts : [c]).map((a) => ({ ...a, at: new Date(c.createdAt) })))
    .map((a) => ({ ...a, input: a.inputTokens + a.cacheReadTokens + a.cacheWriteTokens }))
    .filter((a) => a.input > 0) // not the local brain, not an API error
    .sort((a, b) => a.at - b.at);

  const sum = (list, f) => list.reduce((n, x) => n + f(x), 0);
  const rate = (list) => (list.length ? sum(list, (a) => a.cacheReadTokens) / sum(list, (a) => a.input) : null);
  const saved = (list) => sum(list, (a) => {
    const full = costWithoutCache(a);
    return full === null || a.costUsd == null ? 0 : full - a.costUsd;
  });

  const daily = new Map();
  for (let i = days - 1; i >= 0; i -= 1) daily.set(dayKey(new Date(now.getTime() - i * 864e5), timeZone), []);
  for (const a of used) daily.get(dayKey(a.at, timeZone))?.push(a);

  const main = claude.model;
  const second = claude.escalateModel === main ? '' : claude.escalateModel;
  const models = [...new Set([main, second, ...used.map((a) => a.model)])].filter(Boolean).map((model) => {
    const list = used.filter((a) => a.model === model);
    const soon = list.filter((a, i) => i > 0 && a.at - list[i - 1].at <= TTL_MS[ttl]).length;
    const soonRate = list.length ? soon / list.length : null;
    const needed = neededRate(claude.prices[model], ttl);
    // Real savings when the cache was used; otherwise what the time between the calls says.
    const cached = list.some((a) => a.cacheReadTokens + a.cacheWriteTokens > 0);
    const pays = cached ? saved(list) > 0 : soonRate >= needed;
    return {
      model,
      role: model === main ? 'main' : model === second ? 'second' : 'other',
      on: model === main || (model === second && Boolean(settings.cacheEscalateModel)),
      calls: list.length, hitRate: rate(list), soonRate, neededRate: needed, savedUsd: saved(list),
      verdict: needed === null ? 'noPrice' : list.length < MIN_CALLS ? 'few' : pays ? 'pays' : 'costs',
    };
  });

  return {
    days, ttl, minCalls: MIN_CALLS, calls: used.length, hitRate: rate(used), savedUsd: saved(used), models,
    daily: [...daily].map(([date, list]) => ({
      date, calls: list.length, hitRate: rate(list), read: sum(list, (a) => a.cacheReadTokens), input: sum(list, (a) => a.input),
    })),
  };
}
