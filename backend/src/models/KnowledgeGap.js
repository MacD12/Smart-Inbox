import mongoose from 'mongoose';

/** A fact a customer asked for that the knowledge base does not have. One record per message (Agent → Improve → Missing knowledge). */
const knowledgeGapSchema = new mongoose.Schema(
  {
    question: { type: String, required: true, trim: true, maxlength: 200 }, // written by Claude: short, English, no personal details
    category: String,
    language: String, // the customer's language
    conversation: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversation' },
    message: { type: mongoose.Schema.Types.ObjectId, ref: 'Message' },
    status: { type: String, enum: ['open', 'added', 'dismissed'], default: 'open', index: true },
  },
  { timestamps: true },
);

export const KnowledgeGap = mongoose.model('KnowledgeGap', knowledgeGapSchema);
