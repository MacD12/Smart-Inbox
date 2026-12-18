import mongoose from 'mongoose';

export const CATEGORIES = ['lead', 'support', 'payment', 'project_update', 'complaint', 'faq', 'spam', 'personal', 'other'];
export const STATUSES = ['open', 'awaiting_approval', 'replied', 'closed'];

const conversationSchema = new mongoose.Schema(
  {
    channel: { type: String, enum: ['email', 'whatsapp'], required: true },
    contact: { type: mongoose.Schema.Types.ObjectId, ref: 'Contact', required: true },
    subject: String,
    externalThreadId: { type: String, index: true }, // Gmail threadId or WhatsApp wa_id
    status: { type: String, enum: STATUSES, default: 'open', index: true },
    category: { type: String, enum: CATEGORIES, default: 'other', index: true },
    urgency: { type: String, enum: ['low', 'normal', 'high'], default: 'normal' },
    sentiment: { type: String, enum: ['positive', 'neutral', 'negative'], default: 'neutral' },
    assignee: String,
    lastMessageAt: { type: Date, default: Date.now, index: true },
    lastInboundAt: Date, // used for the WhatsApp 24-hour customer service window
    unread: { type: Boolean, default: true },
    answeringUntil: Date, // lock while waiting WhatsApp messages are being answered (services/debounce.js)
  },
  { timestamps: true },
);

export const Conversation = mongoose.model('Conversation', conversationSchema);
