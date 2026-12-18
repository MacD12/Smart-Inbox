import { config } from '../config.js';
import { AiCall } from '../models/index.js';
import { checkBudget } from './budget.js';
import { bus } from './events.js';

/** Measuring the AI: tokens, cost and time of every decision (model AiCall). */

const n = (x) => Number(x) || 0;
const unpriced = new Set(); // models we already warned about

/** One model's usage in USD, or null when the model has no price in config.js. */
function usageCost(model, u) {
  const base = config.claude.prices[model];
  if (!base) {
    if (model && !unpriced.has(model)) {
      unpriced.add(model);
      console.warn(`[ai] No price for the model "${model}": its cost is not counted. Add it with CLAUDE_PRICES in backend/.env.`);
    }
    return null;
  }
  const read = n(u.cache_read_input_tokens);
  const write = n(u.cache_creation_input_tokens);
  // The API says how much was written for 1 hour; everything else was written for 5 minutes.
  const write1h = Math.min(write, n(u.cache_creation?.ephemeral_1h_input_tokens));
  const prompt = n(u.input_tokens) + read + write;
  const p = base.long && prompt > base.long.over ? base.long : base;
  return (n(u.input_tokens) * p.input + n(u.output_tokens) * p.output + read * p.cacheRead
    + (write - write1h) * p.cacheWrite5m + write1h * p.cacheWrite1h) / 1e6;
}

/**
 * Tokens and cost of a Claude response. When a backup model answered, the response lists every attempt
 * with its own model, and all of them are counted. Without a response (an API error) everything is 0.
 */
export function readUsage(response, model = response?.model) {
  const usage = response?.usage;
  const attempts = (usage?.iterations ?? []).filter((x) => x.type === 'message' || x.type === 'fallback_message');
  const out = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0 };
  for (const u of attempts.length ? attempts : usage ? [usage] : []) {
    out.inputTokens += n(u.input_tokens);
    out.outputTokens += n(u.output_tokens);
    out.cacheReadTokens += n(u.cache_read_input_tokens);
    out.cacheWriteTokens += n(u.cache_creation_input_tokens);
    const cost = usageCost(u.model || model, u);
    out.costUsd = cost === null || out.costUsd === null ? null : out.costUsd + cost;
  }
  return out;
}

/** What a saved call would have cost without the cache, or null when its model has no price. */
export const costWithoutCache = (c) => usageCost(c.model, { input_tokens: c.inputTokens + c.cacheReadTokens + c.cacheWriteTokens, output_tokens: c.outputTokens });

/** A short, stable code for an API error. Never its text, which can quote the request. */
export const errorCodeOf = (err) => String(err?.errorCode || err?.type || err?.status || err?.name || 'unknown').slice(0, 80);

/** Save one decision and tell the dashboard. Measuring must never stop a customer's message, so it never throws. */
export async function recordAiCall(call) {
  try {
    const saved = await AiCall.create(call);
    bus.emit('ai.call', {
      id: saved._id, conversation: saved.conversation, channel: saved.channel, source: saved.source, route: saved.route,
      model: saved.model, ok: saved.ok, costUsd: saved.costUsd, latencyMs: saved.latencyMs, category: saved.category, decision: saved.decision,
    });
    if (saved.costUsd > 0) await checkBudget().catch((err) => console.warn(`[ai] The budget could not be checked: ${err.message}`));
    return saved;
  } catch (err) {
    console.warn(`[ai] This AI call could not be recorded: ${err.message}`);
    return null;
  }
}
