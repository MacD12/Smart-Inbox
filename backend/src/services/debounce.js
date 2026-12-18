import { config } from '../config.js';
import { Conversation, Message } from '../models/index.js';

/**
 * People write on WhatsApp in several short messages. Each one is saved at once with "pendingUntil" (the end of
 * the quiet period); when the customer stops writing, all of them are analysed ONCE, as one text.
 *
 * What is waiting lives in MongoDB (Message.pendingUntil). The timers here only say when to look, so after a
 * restart startDebounce() finds the waiting messages again and nothing is lost.
 */

const LEASE_MS = 8 * 60_000; // longer than two slow AI calls with their retries; renewed while the work goes on
const BUSY_RETRY_MS = 2000; // another message of this chat is being answered right now
const FAILED_RETRY_MS = 30_000;
const SWEEP_MS = 60_000;
const MAX_TRIES = 3; // each try can cost an AI call
const MAX_WAIT = 6; // someone who keeps on writing is answered after 6 quiet periods at the latest
const waiting = { pendingUntil: { $gt: new Date(0) } };

const timers = new Map(); // conversation id -> timer
let handler = null;
let sweeper = null;

/** The pipeline says here how waiting messages are answered: async (conversationId, messages, settle). */
export const onQuiet = (fn) => { handler = fn; };

/** Quiet period in ms for a new message; 0 = answer it straight away. Tests switch it on with config.debounceInTests. */
export function quietPeriod({ channel, source, settings }) {
  if (channel !== 'whatsapp' || source !== 'inbound' || (config.testRun && !config.debounceInTests)) return 0;
  return Math.max(0, settings.whatsappDebounceSeconds ?? 20) * 1000;
}

/** Until when a new message waits: every message starts the quiet period again, up to a limit. */
export async function waitUntil(conversationId, ms, now = new Date()) {
  const first = await Message.findOne({ conversation: conversationId, ...waiting }).sort({ createdAt: 1 }).select('createdAt').lean();
  const latest = (first?.createdAt ?? now).getTime() + ms * MAX_WAIT;
  return new Date(Math.max(now.getTime(), Math.min(now.getTime() + ms, latest)));
}

export function schedule(conversationId, at) {
  const id = String(conversationId);
  clearTimeout(timers.get(id));
  timers.set(id, setTimeout(() => {
    timers.delete(id);
    flush(id).catch((err) => console.error('[whatsapp] waiting messages could not be read, trying again soon:', err.message));
  }, Math.max(0, new Date(at).getTime() - Date.now())).unref());
}

/** Answer the waiting messages of one conversation, if the customer has stopped writing. */
export async function flush(conversationId) {
  const filter = { conversation: conversationId, ...waiting };
  const last = await Message.findOne(filter).sort({ pendingUntil: -1 }).select('pendingUntil').lean();
  if (!last) return;
  if (last.pendingUntil > new Date()) { schedule(conversationId, last.pendingUntil); return; }

  // One answer at a time per conversation, also with two servers. After a crash the lock ends by itself.
  let lock = new Date(Date.now() + LEASE_MS);
  const locked = await Conversation.updateOne(
    { _id: conversationId, $or: [{ answeringUntil: null }, { answeringUntil: { $lte: new Date() } }] },
    { answeringUntil: lock }, { timestamps: false },
  );
  if (!locked.matchedCount) { schedule(conversationId, Date.now() + BUSY_RETRY_MS); return; }

  // The answer may wait for other Claude calls first (claudeGate.js), so the lock is kept alive until it is done.
  let renewing = Promise.resolve();
  const renew = setInterval(() => {
    const next = new Date(Date.now() + LEASE_MS);
    renewing = Conversation.updateOne({ _id: conversationId, answeringUntil: lock }, { answeringUntil: next }, { timestamps: false })
      .then((r) => { if (r.matchedCount) lock = next; }, () => {}); // the next minute tries again
  }, config.lockRenewMs);

  let retryIn = null;
  try {
    const messages = await Message.find(filter).sort({ createdAt: 1, _id: 1 });
    if (!messages.length) return;
    const ids = messages.map((m) => m._id);
    const settle = () => Message.updateMany({ _id: { $in: ids } }, { $unset: { pendingUntil: 1 } });
    const givenUp = messages.some((m) => (m.tries ?? 0) >= MAX_TRIES);
    await Message.updateMany({ _id: { $in: ids } }, { $inc: { tries: 1 } });
    await handler(conversationId, messages, { settle, givenUp });
  } catch (err) {
    console.error('[whatsapp] a message could not be processed, trying again soon:', err.message);
    retryIn = FAILED_RETRY_MS;
  } finally {
    clearInterval(renew);
    await renewing;
    await Conversation.updateOne({ _id: conversationId, answeringUntil: lock }, { $unset: { answeringUntil: 1 } }, { timestamps: false });
  }
  // A message that came in during the AI call has its own timer; it retries while this one holds the lock.
  if (retryIn) schedule(conversationId, Date.now() + retryIn);
}

async function sweep() {
  for (const id of await Message.distinct('conversation', waiting)) if (!timers.has(String(id))) schedule(id, 0);
}

/** On server start: pick up what was waiting before the restart, then look every minute in case a timer was lost. */
export function startDebounce() {
  if (sweeper) return undefined;
  const run = () => sweep().catch((err) => console.error('[whatsapp] could not look for waiting messages:', err.message));
  sweeper = setInterval(run, SWEEP_MS);
  sweeper.unref();
  return run();
}

/** Tests: forget every timer, like a server that stops. The database keeps what is waiting. */
export function stopDebounce() {
  clearInterval(sweeper);
  sweeper = null;
  for (const t of timers.values()) clearTimeout(t);
  timers.clear();
}

const queues = new Map();
/** Run work for the same key one after the other: two quick messages from a new customer must not make two chats. */
export function inOrder(key, fn) {
  const run = (queues.get(key) ?? Promise.resolve()).then(fn, fn);
  const tail = run.catch(() => {});
  queues.set(key, tail);
  tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return run;
}
