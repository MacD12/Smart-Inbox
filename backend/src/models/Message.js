import mongoose from 'mongoose';

const messageSchema = new mongoose.Schema(
  {
    conversation: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversation', required: true, index: true },
    direction: { type: String, enum: ['inbound', 'outbound'], required: true },
    body: { type: String, required: true },
    externalId: { type: String, index: true, sparse: true }, // provider message id (dedupe)
    rfcMessageId: String, // email Message-ID header, used for In-Reply-To threading
    rfcReferences: String, // email References chain (space separated), used for IMAP/SMTP threading
    // Outbound lifecycle: draft -> approved -> sent | failed ; rejected drafts stay for learning
    status: { type: String, enum: ['received', 'draft', 'sent', 'failed', 'rejected'], default: 'received' },
    sentBy: { type: String, enum: ['customer', 'ai_auto', 'human', 'ai_approved'], default: 'customer' },
    // WhatsApp delivery receipts from Meta's status webhooks (outbound only)
    delivery: { type: String, enum: ['sent', 'delivered', 'read', 'failed'] },
    // Agent → Improve: has a person turned this draft into a lesson (or dismissed it)?
    learnStatus: { type: String, enum: ['learned', 'dismissed'] },
    ai: {
      confidence: Number,
      reason: String, // why it was / wasn't auto-sent
      model: String,
      originalDraft: String, // kept when a human edits, so we can learn from edits
      examples: [{ type: mongoose.Schema.Types.ObjectId, ref: 'TrainingExample' }], // training examples given to the AI
      replyTo: { type: mongoose.Schema.Types.ObjectId, ref: 'Message', index: true, sparse: true }, // the customer's message this answers
    },
    error: String,
    // Inbound WhatsApp messages waiting to be analysed together (services/debounce.js)
    pendingUntil: { type: Date, index: true, sparse: true }, // end of the quiet period; removed once they are answered
    tries: Number, // how often an answer was started, so a broken message cannot cost AI calls forever
    needsHuman: String, // why a person must look at this message (a photo, a voice note...)
  },
  { timestamps: true },
);

export const Message = mongoose.model('Message', messageSchema);
