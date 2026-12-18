import { Router } from 'express';
import { z } from 'zod';
import { Setting, AuditLog, CATEGORIES } from '../models/index.js';
import { aiStatus, checkBudget } from '../services/budget.js';
import { asyncHandler } from '../middleware/auth.js';
import { config, isDemoAI } from '../config.js';
import { gmailActive } from '../channels/gmail.js';
import { emailProvider, emailActive } from '../channels/email.js';
import { whatsappActive } from '../channels/whatsapp.js';
import { renderEmail } from '../services/emailTemplate.js';

const r = Router();
const mode = z.enum(['off', 'draft', 'auto']);
const body = z.object({
  killSwitch: z.boolean(),
  channelModes: z.object({ email: mode, whatsapp: mode }),
  autoSendCategories: z.array(z.enum(CATEGORIES)),
  confidenceThreshold: z.number().min(0.5).max(1),
  escalateBelowConfidence: z.number().min(0).max(1),
  cacheTtl: z.enum(['5m', '1h']),
  cacheEscalateModel: z.boolean(),
  dailyAiBudgetUsd: z.number().min(0).max(100_000),
  monthlyAiBudgetUsd: z.number().min(0).max(100_000),
  localAnswering: z.enum(['off', 'shadow', 'on']),
  localRows: z.array(z.string().regex(/^[a-z_]{2,20}:[a-z]{2,8}$/)).max(100).transform((rows) => [...new Set(rows)]),
  localExampleThreshold: z.number().min(0.6).max(1),
  businessHours: z.object({
    timezone: z.string(),
    start: z.string().regex(/^\d{2}:\d{2}$/),
    end: z.string().regex(/^\d{2}:\d{2}$/),
    days: z.array(z.number().int().min(0).max(6)),
  }),
  emailBranding: z.object({
    enabled: z.boolean(),
    brandName: z.string().trim().max(80),
    tagline: z.string().trim().max(120),
    logoUrl: z.union([z.literal(''), z.string().trim().max(500).regex(/^https:\/\/\S+$/, 'The logo must be a public https:// image link')]),
    brandColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/),
    signOff: z.string().trim().max(60),
    signatureName: z.string().trim().max(80),
    phone: z.string().trim().max(40),
    email: z.union([z.literal(''), z.string().trim().email().max(120)]),
    website: z.string().trim().max(200),
    bookingUrl: z.union([z.literal(''), z.string().trim().max(300).regex(/^https:\/\/\S+$/, 'The booking link must start with https://')]),
    instagram: z.string().trim().max(120),
    address: z.string().trim().max(200),
    footerNote: z.string().trim().max(200),
  }).partial(),
  awayEnabled: z.boolean(),
  awayMessage: z.string().max(1000),
  awayMessages: z.record(z.string().regex(/^(singlish|[a-z]{2,3}(-[a-z0-9]{2,8})?)$/), z.string().max(1000))
    .transform((m) => Object.fromEntries(Object.entries(m).filter(([, v]) => v.trim()))), // drop empty translations
  defaultLanguage: z.string().regex(/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/),
  maxAutoRepliesPerContactPerHour: z.number().int().min(1).max(50),
  whatsappDebounceSeconds: z.number().int().min(0).max(120),
  tone: z.string().max(500),
}).partial();

r.get('/', asyncHandler(async (_req, res) => {
  const [s, status] = await Promise.all([Setting.get(), aiStatus()]);
  res.json({
    ...s.toObject(),
    system: {
      budget: { periods: status.periods, unknown: status.unknown },
      aiMode: isDemoAI() ? 'offline-demo' : 'claude',
      model: isDemoAI() ? null : config.claude.model,
      escalateModel: isDemoAI() ? null : config.claude.escalateModel || null,
      gmailConnected: gmailActive(),
      emailProvider: emailProvider(),
      emailConnected: emailActive(),
      whatsappConnected: whatsappActive(),
    },
  });
}));

r.put('/', asyncHandler(async (req, res) => {
  const update = body.parse(req.body);
  const { emailBranding, ...rest } = update;
  // Save branding field by field, so sending part of it does not wipe the rest.
  const set = { ...rest, ...Object.fromEntries(Object.entries(emailBranding ?? {}).map(([k, v]) => [`emailBranding.${k}`, v])) };
  const s = await Setting.findOneAndUpdate({ key: 'global' }, { $set: set }, { returnDocument: 'after', upsert: true, runValidators: true });
  await AuditLog.create({ action: 'settings.updated', actor: 'admin', details: update });
  await checkBudget(); // a new budget opens or closes Claude at once
  res.json(s);
}));

// Preview of the branded email (Settings page), from the branding being edited (not yet saved).
const previewBody = z.object({
  emailBranding: body.shape.emailBranding.unwrap().optional(),
  language: z.enum(['en', 'si', 'ta']).default('en'),
});
const SAMPLE_REPLY = {
  en: 'Dear Anna,\n\nThank you for contacting us. Here are our most popular options:\n\nSURF LESSONS (all levels)\n- Surf lesson: $15 per lesson\n  1 hour · Surfboard included · 2 students per instructor\n- Surf course: $40 per day\n  2 lessons a day · One-to-one teaching\n\nPlease let us know your dates and we will confirm availability.',
  si: 'ආයුබෝවන් අන්නා,\n\nඅප හා සම්බන්ධ වීම ගැන ස්තූතියි. අපගේ ජනප්‍රිය විකල්ප මෙන්න:\n\nSURF LESSONS\n- සර්ෆ් පාඩම: $15 per lesson\n  පැය 1 · සර්ෆ් පුවරුව ඇතුළත්\n\nකරුණාකර ඔබගේ දින අපට දන්වන්න.',
  ta: 'வணக்கம் அன்னா,\n\nஎங்களைத் தொடர்பு கொண்டதற்கு நன்றி. எங்கள் பிரபலமான தேர்வுகள்:\n\nSURF LESSONS\n- சர்ஃப் பாடம்: $15 per lesson\n  1 மணி நேரம் · சர்ஃப் பலகை அடங்கும்\n\nஉங்கள் தேதிகளைத் தெரியப்படுத்துங்கள்.',
};
r.post('/email-preview', asyncHandler(async (req, res) => {
  const { emailBranding, language } = previewBody.parse(req.body);
  const saved = (await Setting.get()).emailBranding?.toObject?.() ?? {};
  const { html, text } = renderEmail({ body: SAMPLE_REPLY[language], branding: { ...saved, ...emailBranding, enabled: true }, language, fallbackName: config.businessName });
  res.json({ html, text });
}));

export default r;
