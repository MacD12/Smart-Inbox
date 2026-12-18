import mongoose from 'mongoose';

const auditSchema = new mongoose.Schema(
  {
    action: { type: String, required: true }, // e.g. message.received, reply.auto_sent, draft.approved
    actor: { type: String, default: 'system' },
    conversation: { type: mongoose.Schema.Types.ObjectId, ref: 'Conversation' },
    details: mongoose.Schema.Types.Mixed,
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

export const AuditLog = mongoose.model('AuditLog', auditSchema);
