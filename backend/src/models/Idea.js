import mongoose from 'mongoose';

export const IDEA_AREAS = ['knowledge', 'training', 'tone', 'automation', 'business'];
export const IDEA_STATUSES = ['new', 'planned', 'done'];

/** An idea for improving the agent or the business (AI brain page): the team's own, or suggested by Claude. */
const ideaSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 200 },
    why: { type: String, default: '', trim: true, maxlength: 2000 },
    action: { type: String, default: '', trim: true, maxlength: 2000 },
    area: { type: String, enum: IDEA_AREAS, default: 'business' },
    impact: { type: String, enum: ['high', 'medium', 'low'], default: 'medium' },
    // For area "knowledge": a suggested knowledge item. Facts Claude does not know are left as [blanks].
    draftTitle: { type: String, default: '', trim: true, maxlength: 200 },
    draftContent: { type: String, default: '', trim: true, maxlength: 5000 },
    origin: { type: String, enum: ['team', 'claude'], default: 'team' },
    original: { type: String, default: '', trim: true, maxlength: 2000 }, // the team's own words, before Claude improved them
    status: { type: String, enum: IDEA_STATUSES, default: 'new', index: true },
    doneAt: Date,
  },
  { timestamps: true },
);

export const Idea = mongoose.model('Idea', ideaSchema);
