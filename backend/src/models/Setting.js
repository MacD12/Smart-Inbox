import mongoose from 'mongoose';

/** Single settings document (key = "global"). */
const settingSchema = new mongoose.Schema(
  {
    key: { type: String, default: 'global', unique: true },
    killSwitch: { type: Boolean, default: false }, // pauses ALL auto-sending
    channelModes: {
      email: { type: String, enum: ['off', 'draft', 'auto'], default: 'draft' },
      whatsapp: { type: String, enum: ['off', 'draft', 'auto'], default: 'draft' },
    },
    // Categories allowed to auto-send when the channel is in "auto" mode
    autoSendCategories: { type: [String], default: ['faq'] },
    confidenceThreshold: { type: Number, default: 0.85, min: 0, max: 1 },
    // Below this confidence the stronger Claude model (CLAUDE_MODEL_ESCALATE) answers again, once.
    escalateBelowConfidence: { type: Number, default: 0.6, min: 0, max: 1 },
    // How long Claude keeps the knowledge base in its cache. 1h costs more to write, but more messages can use it.
    cacheTtl: { type: String, enum: ['5m', '1h'], default: '1h' },
    // The second model is asked rarely, so writing its cache usually costs more than it saves.
    cacheEscalateModel: { type: Boolean, default: false },
    // AI budget in USD, in the business time zone. From 80% the second model is paused; at 100% Claude is not asked
    // and the local brain writes drafts (services/budget.js). 0 = never ask Claude.
    dailyAiBudgetUsd: { type: Number, default: 3, min: 0 },
    monthlyAiBudgetUsd: { type: Number, default: 50, min: 0 },
    // The system's own brain (services/localBrain.js). shadow = Claude answers and the local brain is only compared with
    // it; on = it may also answer alone, but only in the rows ticked here ("faq:en") that the comparison shows as ready.
    localAnswering: { type: String, enum: ['off', 'shadow', 'on'], default: 'shadow' },
    localRows: { type: [String], default: [] },
    localExampleThreshold: { type: Number, default: 0.8, min: 0.6, max: 1 }, // how alike a training example must be
    businessHours: {
      timezone: { type: String, default: 'Asia/Colombo' },
      start: { type: String, default: '09:00' },
      end: { type: String, default: '18:00' },
      days: { type: [Number], default: [1, 2, 3, 4, 5] }, // 0 = Sunday
    },
    // Branded email layout and signature, added to every email reply when it is sent.
    emailBranding: {
      enabled: { type: Boolean, default: true },
      brandName: { type: String, default: '' }, // empty = BUSINESS_NAME
      tagline: { type: String, default: '' },
      logoUrl: { type: String, default: '' }, // public https:// image
      brandColor: { type: String, default: '#0f766e' },
      accentColor: { type: String, default: '#0f766e' },
      signOff: { type: String, default: 'Kind regards,' },
      signatureName: { type: String, default: '' }, // empty = "The <brand> Team"
      phone: { type: String, default: '' },
      email: { type: String, default: '' },
      website: { type: String, default: '' },
      bookingUrl: { type: String, default: '' }, // https:// booking page: a button in emails that quote prices
      instagram: { type: String, default: '' },
      address: { type: String, default: '' },
      footerNote: { type: String, default: '' },
    },
    // Where the business's website contradicts itself, for the owner to correct (Knowledge page).
    websiteConflicts: { type: [String], default: [] },
    // Last good price list from PRICES_URL: { url, fetchedAt, lastTriedAt, error, items } (see services/priceSync.js).
    livePrices: { type: mongoose.Schema.Types.Mixed, default: undefined },
    // Send the away message automatically outside business hours (off = never send it).
    awayEnabled: { type: Boolean, default: true },
    awayMessage: {
      type: String,
      default: 'Thanks for your message! Our team is offline right now and will reply during business hours (Mon-Fri, 9am-6pm).',
    },
    // Optional translations of the away message, keyed by language code ({ si: '...', ta: '...' }).
    // The customer's detected language is used when present, else awayMessage.
    awayMessages: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    // Language the AI replies in when it cannot tell the customer's language (ISO 639-1 code).
    defaultLanguage: { type: String, default: 'en' },
    maxAutoRepliesPerContactPerHour: { type: Number, default: 3 },
    // WhatsApp: wait this long after the customer's last message, then answer all of them together (0 = do not wait).
    whatsappDebounceSeconds: { type: Number, default: 20, min: 0, max: 120 },
    tone: { type: String, default: 'Friendly, short and professional. Use the customer\'s language.' },
  },
  { timestamps: true },
);

settingSchema.statics.get = async function get() {
  return (await this.findOne({ key: 'global' })) || this.create({ key: 'global' });
};

export const Setting = mongoose.model('Setting', settingSchema);
