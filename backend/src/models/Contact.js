import mongoose from 'mongoose';

const contactSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true },
    email: { type: String, lowercase: true, trim: true, index: true, sparse: true },
    phone: { type: String, trim: true, index: true, sparse: true }, // E.164 digits, e.g. 94771234567
    company: { type: String, trim: true },
    language: { type: String, default: 'en' }, // last detected language: ISO 639-1 code (en, si, ta, de...) or "singlish"
    tags: [String],
    blocked: { type: Boolean, default: false }, // never auto-reply
    vip: { type: Boolean, default: false }, // always route to a human
    notes: String,
  },
  { timestamps: true },
);

export const Contact = mongoose.model('Contact', contactSchema);
