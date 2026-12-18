import { config } from '../config.js';
import { bus } from './events.js';

/**
 * Every call to Claude goes through here: at most 3 at the same time, none while the AI budget is used up (budget.js),
 * none while the account cannot pay or the key is not accepted, and none before the time Claude asked us to wait.
 */

const MAX_RUNNING = 3;
const PROBE_MS = 15 * 60_000; // while stopped, one message per 15 minutes tries Claude again
const LONGEST_WAIT_MS = 20_000; // a customer's message does not wait longer than this for a retry
const SPEND_LIMIT = 'enforced_spend_limit_reached';

/** Run at most "max" jobs at the same time; the others wait in the order they came. */
export function createQueue(max) {
  const waiting = [];
  let running = 0;
  return async (job) => {
    if (running >= max) await new Promise((start) => { waiting.push(start); });
    else running += 1;
    try { return await job(); } finally {
      const next = waiting.shift();
      if (next) next(); // gives its place to the next one, so nobody can slip in between
      else running -= 1;
    }
  };
}

let queue = createQueue(MAX_RUNNING);
let stop = null; // { code, reason, detail, since, nextProbeAt }: every call would fail until the owner does something
let pausedUntil = 0; // "too many requests": Claude said when we may ask again

export const accountStop = () => stop;
/** Tests: start again with an open gate. */
export const resetGate = () => { queue = createQueue(MAX_RUNNING); stop = null; pausedUntil = 0; };

/** How long the API asks us to wait, in ms, or null when it does not say. */
export function retryAfterMs(headers, now = Date.now()) {
  const ms = Number.parseFloat(headers?.get?.('retry-after-ms'));
  if (ms >= 0) return ms;
  const value = headers?.get?.('retry-after');
  if (!value) return null;
  const wait = /^\s*\d/.test(value) ? Number.parseFloat(value) * 1000 : Date.parse(value) - now; // seconds or a date
  return Number.isNaN(wait) ? null : Math.max(0, wait);
}

/**
 * The SDK retries by itself and waits as long as retry-after says, even an hour. This fetch tells it not to retry
 * when the wait is too long for a customer's message, or when the spending limit makes every retry useless.
 */
export const patientFetch = (send = fetch) => async (url, init) => {
  const res = await send(url, init);
  if (res.ok) return res;
  const limited = res.status === 429 && await res.clone().json().then((b) => b?.error?.details?.error_code === SPEND_LIMIT).catch(() => false);
  if (!limited && !(retryAfterMs(res.headers) > LONGEST_WAIT_MS)) return res;
  const headers = new Headers(res.headers);
  headers.set('x-should-retry', 'false');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
};

/** Errors that the next call would get too: 'auth' | 'billing' | 'spend_limit', or null for a passing problem. */
export function stopCode(err) {
  if (err?.errorCode === SPEND_LIMIT) return 'spend_limit';
  if (err?.status === 401) return 'auth';
  if (err?.status === 402 || err?.type === 'billing_error') return 'billing';
  const text = String(err?.error?.error?.message || err?.message || '');
  return [400, 403].includes(err?.status) && /credit balance|billing|spend(ing)? limit|usage limit/i.test(text) ? 'billing' : null;
}

/** Claude's own words about an error, for the banner. Never with the key in it. */
function claudeWords(err) {
  const text = String(err?.error?.error?.message || '').trim();
  return (config.claude.apiKey ? text.replaceAll(config.claude.apiKey, '[key]') : text).slice(0, 200);
}

/** A call failed. why = the error in plain words. */
export function claudeFailure(err, why, now = Date.now()) {
  const code = stopCode(err);
  if (code) {
    const isNew = stop?.code !== code;
    stop = { code, reason: why, detail: claudeWords(err), since: isNew ? new Date(now) : stop.since, nextProbeAt: new Date(now + PROBE_MS) };
    if (isNew) bus.emit('alert', { kind: 'account', code });
    bus.emit('ai.status');
  } else if (err?.status === 429) {
    pausedUntil = Math.max(pausedUntil, now + (retryAfterMs(err.headers, now) ?? 0));
  }
}

/** A call that began at "started" worked. One that began before the stop proves nothing about now. */
export function claudeSuccess(started) {
  if (!stop || started < stop.since.getTime()) return;
  stop = null;
  bus.emit('ai.status');
}

/** Why Claude may not be asked now, or null. While stopped, the first message after 15 minutes may try. */
function blocked(now = Date.now()) {
  if (stop) {
    if (now < stop.nextProbeAt.getTime()) return { code: stop.code, why: stop.reason };
    stop = { ...stop, nextProbeAt: new Date(now + PROBE_MS) }; // only this one
    return null;
  }
  return now < pausedUntil ? { code: 'rate_limit_wait', why: 'Claude asked us to wait a little: too many requests.' } : null;
}

/** No budget: for code that runs without a database. */
export const noLimits = async () => ({ stop: null, second: true });

/**
 * Wait for a free place, then run "call", or return { blocked: { code, why } } without calling.
 * limits: async () => ({ stop, second }), the budget (see aiLimits in budget.js). It is asked again here, because
 * the calls before this one in the queue may have used up the rest.
 */
export const throughGate = (limits, call) => queue(async () => {
  const no = (await limits()).stop ?? blocked();
  return no ? { blocked: no } : call();
});
