import mongoose from 'mongoose';
import { CATEGORIES } from './Conversation.js';

/**
 * skipped           no AI was needed
 * local             answered by the system's own brain, without Claude (free)
 * claude            answered by the default Claude model
 * claude_escalated  answered by the second, stronger Claude model
 * fallback          Claude could not answer: the local brain wrote a backup draft
 */
export const AI_ROUTES = ['skipped', 'local', 'claude', 'claude_escalated', 'fallback'];
// inbound = a real customer message, try = Agent → Try it, test = Simulator, ideas = AI brain → ideas
export const AI_SOURCES = ['inbound', 'try', 'test', 'ideas'];

const usage = {
  model: String,
  ok: { type: Boolean, default: true },
  errorCode: String, // a short code, never the text of the error
  stopReason: String,
  latencyMs: { type: Number, default: 0 },
  inputTokens: { type: Number, default: 0 }, // not from the cache; all input = input + cacheRead + cacheWrite
  outputTokens: { type: Number, default: 0 },
  cacheReadTokens: { type: Number, default: 0 },
  cacheWriteTokens: { type: Number, default: 0 },
  costUsd: { type: Number, default: 0 }, // null = used a model that has no price in config.js
};

/** One AI decision: who answered, how long it took and what it cost. Never store message text here. */
const aiCallSchema = new mongoose.Schema(
  {
    conversation: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversation' },
    message: { type: mongoose.Schema.Types.ObjectId, ref: 'Message' }, // the customer's message
    channel: { type: String, enum: ['email', 'whatsapp'] },
    route: { type: String, enum: AI_ROUTES, required: true },
    ...usage,
    // Only when two models were asked: each call by itself. The numbers above are then both together.
    attempts: { type: [new mongoose.Schema(usage, { _id: false })], default: undefined },
    category: { type: String, enum: CATEGORIES },
    language: String,
    confidence: Number,
    // What the local brain would have answered to a message that Claude answered (services/localBrain.js). No text.
    shadow: {
      type: new mongoose.Schema({
        category: { type: String, enum: CATEGORIES }, // the local brain's own category and language
        language: String,
        source: { type: String, enum: ['example', 'quote', 'knowledge', 'none'] }, // where its facts came from
        sameCategory: Boolean,
        sameSource: Boolean,
        agreed: Boolean, // both
      }, { _id: false }),
      default: undefined,
    },
    decision: String, // auto_send | draft | ignore (see services/rules.js)
    source: { type: String, enum: AI_SOURCES, default: 'inbound' },
  },
  { timestamps: true },
);
aiCallSchema.index({ createdAt: -1 });

export const AiCall = mongoose.model('AiCall', aiCallSchema);
