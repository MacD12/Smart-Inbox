import mongoose from 'mongoose';
import { CATEGORIES } from './Conversation.js';

/**
 * A "teach the agent" example: a customer message and the reply the team wants for it.
 * Created from approved / edited / rejected drafts (Agent → Improve) or written by hand.
 * The most similar examples are shown to Claude with every new message; the offline brain
 * reuses an example's reply when a new message is very similar.
 */
const trainingExampleSchema = new mongoose.Schema(
  {
    customerMessage: { type: String, required: true, trim: true, maxlength: 5000 },
    idealReply: { type: String, required: true, trim: true, maxlength: 5000 },
    category: { type: String, enum: [...CATEGORIES, ''], default: '' },
    language: { type: String, default: '' },
    channel: { type: String, enum: ['any', 'email', 'whatsapp'], default: 'any' },
    active: { type: Boolean, default: true },
    source: { type: String, enum: ['manual', 'edited', 'rejected', 'lowconf', 'approved'], default: 'manual' },
    message: { type: mongoose.Schema.Types.ObjectId, ref: 'Message' }, // the draft it was learned from
    uses: { type: Number, default: 0 }, // how often it was picked for a new message
    lastUsedAt: Date,
  },
  { timestamps: true },
);

export const TrainingExample = mongoose.model('TrainingExample', trainingExampleSchema);
