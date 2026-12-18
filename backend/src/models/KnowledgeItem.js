import mongoose from 'mongoose';

const knowledgeSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    content: { type: String, required: true },
    tags: [String],
    active: { type: Boolean, default: true },
    // Topic group shown on the Knowledge page ("Prices and packages", "Safety and health"...).
    section: { type: String, default: '', trim: true },
    // The answer only says a team member will confirm: a reply built from it always waits for a person.
    handoff: { type: Boolean, default: false },
    // 'manual' = written by the team; 'website-prices' = rebuilt automatically from the live price list.
    source: { type: String, default: 'manual' },
  },
  { timestamps: true },
);

export const KnowledgeItem = mongoose.model('KnowledgeItem', knowledgeSchema);
