import { Router } from 'express';
import { z } from 'zod';
import { config, isDemoAI, modelNames } from '../config.js';
import { AuditLog } from '../models/index.js';
import { asyncHandler } from '../middleware/auth.js';
import { bus } from '../services/events.js';
import { checkClaude, claudeState } from '../services/ai.js';
import { pollGmailNow, pollImapNow } from '../services/poller.js';
import { emailProvider } from '../channels/email.js';
import { imapState, imapConfigured, imapActive, checkImap, sendImapTest } from '../channels/imap.js';
import { gmailState, gmailConfigured, gmailActive, getAuthUrl, disconnectGmail, checkGmail } from '../channels/gmail.js';
import { whatsappState, whatsappConfigured, whatsappActive, checkWhatsApp, sendWhatsAppTemplate } from '../channels/whatsapp.js';

/** Connections page: live status of Claude, Gmail and WhatsApp, plus connect / test actions. */
const r = Router();

r.get('/', asyncHandler(async (_req, res) => {
  const provider = emailProvider();
  const [aiCheck, gmailCheck, imapCheck, whatsappCheck] = await Promise.all([
    checkClaude(),
    provider === 'gmail' ? checkGmail() : null,
    provider === 'imap' ? checkImap() : null,
    checkWhatsApp(),
  ]);
  const { refreshToken, ...gmail } = gmailState; // never send the token to the browser
  res.json({
    publicUrl: config.publicUrl || null,
    ai: { mode: isDemoAI() ? 'offline-demo' : 'claude', model: isDemoAI() ? null : modelNames(), check: aiCheck, lastError: claudeState.lastError, lastErrorAt: claudeState.lastErrorAt },
    email: { provider },
    imap: {
      ...imapState,
      enabled: config.imap.enabled,
      configured: imapConfigured(),
      connected: imapActive(),
      account: config.imap.user || null,
      imap: config.imap.host ? `${config.imap.host}:${config.imap.port}` : null,
      smtp: config.imap.smtpHost ? `${config.imap.smtpHost}:${config.imap.smtpPort}` : null,
      mailbox: config.imap.mailbox,
      saveSent: config.imap.saveSent,
      pollSeconds: config.imap.pollSeconds,
      check: imapCheck,
    },
    gmail: {
      ...gmail,
      hasToken: !!refreshToken,
      enabled: config.gmail.enabled,
      configured: gmailConfigured(),
      connected: gmailActive(),
      redirectUri: config.gmail.redirectUri,
      pollSeconds: config.gmail.pollSeconds,
      check: gmailCheck,
    },
    whatsapp: {
      ...whatsappState,
      enabled: config.whatsapp.enabled,
      configured: whatsappConfigured(),
      connected: whatsappActive(),
      phoneNumberId: config.whatsapp.phoneNumberId || null,
      verifyToken: config.whatsapp.verifyToken || null,
      appSecretSet: !!config.whatsapp.appSecret,
      webhookUrl: config.publicUrl ? `${config.publicUrl}/api/webhooks/whatsapp` : null,
      templateName: config.whatsapp.templateName || null,
      templateLang: config.whatsapp.templateLang,
      check: whatsappCheck,
    },
  });
}));

r.post('/gmail/connect', (_req, res) => {
  if (!gmailConfigured()) return res.status(400).json({ error: 'Add GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET to backend/.env and restart the server first.' });
  if (!config.gmail.enabled) return res.status(400).json({ error: 'GMAIL_ENABLED is false in backend/.env.' });
  res.json({ url: getAuthUrl() });
});

r.post('/gmail/disconnect', asyncHandler(async (_req, res) => {
  const fromEnv = gmailState.source === 'env';
  await disconnectGmail();
  await AuditLog.create({ action: 'gmail.disconnected', actor: 'admin' });
  bus.emit('channels.updated', {});
  res.json({ ok: true, note: fromEnv ? 'Also remove GMAIL_REFRESH_TOKEN from backend/.env, or it comes back after a restart.' : undefined });
}));

r.post('/gmail/poll', asyncHandler(async (_req, res) => {
  res.json(await pollGmailNow());
}));

r.post('/imap/poll', asyncHandler(async (_req, res) => {
  res.json(await pollImapNow());
}));

const mailTestBody = z.object({ to: z.string().trim().email('Enter a valid email address') });
r.post('/imap/test', asyncHandler(async (req, res) => {
  const { to } = mailTestBody.parse(req.body);
  if (!imapActive()) return res.status(400).json({ error: 'Email (IMAP/SMTP) is not connected yet: fill in IMAP_HOST, EMAIL_ADDRESS and EMAIL_PASSWORD in backend/.env and restart.' });
  try {
    const result = await sendImapTest(to);
    res.json({ ok: true, id: result.id });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
}));

const testBody = z.object({ phone: z.string().transform((p) => p.replace(/\D/g, '')).pipe(z.string().regex(/^\d{8,15}$/, 'Phone: country code + number, digits only, e.g. 94771234567')) });

// Sends the approved template (or Meta's built-in "hello_world") to prove sending works end to end.
r.post('/whatsapp/test', asyncHandler(async (req, res) => {
  const { phone } = testBody.parse(req.body);
  if (!whatsappActive()) return res.status(400).json({ error: 'WhatsApp is not connected yet: fill in WHATSAPP_TOKEN and WHATSAPP_PHONE_NUMBER_ID in backend/.env and restart.' });
  const name = config.whatsapp.templateName || 'hello_world';
  const lang = config.whatsapp.templateName ? config.whatsapp.templateLang : 'en_US';
  try {
    const result = await sendWhatsAppTemplate(phone, { name, lang });
    res.json({ ok: true, id: result.id, template: name });
  } catch (err) {
    res.status(502).json({ error: err.message });
  }
}));

export default r;
