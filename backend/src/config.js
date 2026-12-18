import 'dotenv/config';

/** Channel switches default to ON: a channel starts working as soon as its credentials are filled in. */
const on = (v) => String(v ?? 'true').trim().toLowerCase() !== 'false';
// Set by "node --test": tests never send real email or WhatsApp messages and never call Claude (which costs
// money), even with a live mailbox and key in .env.
const testRun = Boolean(process.env.NODE_TEST_CONTEXT);

/**
 * Claude prices in USD per million tokens, used to work out what each call cost (services/aiCalls.js).
 * CONFIRM THESE NUMBERS on the Anthropic pricing page before you rely on the costs: https://platform.claude.com/docs/en/about-claude/pricing
 * They can change, and this table does not update itself. To change one without touching the code, set
 * CLAUDE_PRICES in .env (JSON). Only the numbers you give are replaced, for example:
 *   CLAUDE_PRICES={"claude-haiku-5-5":{"input":0.1,"output":0.5}}
 */
const PRICES = {
  // Haiku 5.5 costs more when the whole prompt is longer than 100,000 tokens ("long").
  'claude-haiku-5-5': {
    input: 0.1, output: 0.5, cacheWrite5m: 0.125, cacheWrite1h: 0.2, cacheRead: 0.01,
    long: { over: 100_000, input: 0.5, output: 2.5, cacheWrite5m: 0.625, cacheWrite1h: 1, cacheRead: 0.05 },
  },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.1 },
  'claude-opus-5-5': { input: 4, output: 20, cacheWrite5m: 5, cacheWrite1h: 8, cacheRead: 0.2 },
  // Older models: they can answer when a newer one declines a message.
  'claude-sonnet-5': { input: 2, output: 10, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.2 },
  'claude-opus-5': { input: 5, output: 25, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5 },
  'claude-opus-4-8': { input: 5, output: 25, cacheWrite5m: 6.25, cacheWrite1h: 10, cacheRead: 0.5 },
};
const PRICE_KEYS = ['input', 'output', 'cacheWrite5m', 'cacheWrite1h', 'cacheRead'];

/** The price table with the changes from CLAUDE_PRICES. A mistake in it is reported and ignored, never a crash. */
export function loadPrices(json = '', table = PRICES) {
  const out = structuredClone(table);
  if (!json.trim()) return out;
  let changes;
  try { changes = JSON.parse(json); } catch { changes = null; }
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
    console.warn('[config] CLAUDE_PRICES is not valid JSON, so it was ignored.');
    return out;
  }
  const valid = (p, keys) => keys.every((k) => Number.isFinite(p?.[k]) && p[k] >= 0);
  for (const [model, change] of Object.entries(changes)) {
    const price = { ...out[model], ...change };
    if (out[model]?.long && change?.long) price.long = { ...out[model].long, ...change.long };
    if (valid(price, PRICE_KEYS) && (!price.long || valid(price.long, ['over', ...PRICE_KEYS]))) out[model] = price;
    else console.warn(`[config] CLAUDE_PRICES: "${model}" was ignored. It needs the numbers ${PRICE_KEYS.join(', ')}.`);
  }
  return out;
}

const DEFAULT_MODEL = 'claude-haiku-5-5';
const claudeModel = (process.env.CLAUDE_MODEL || DEFAULT_MODEL).trim();
// The stronger second model belongs to the default one. With another CLAUDE_MODEL there is no second model unless
// CLAUDE_MODEL_ESCALATE names it: "escalating" from Opus to Sonnet would be a step down.
const escalateModel = (process.env.CLAUDE_MODEL_ESCALATE ?? (claudeModel === DEFAULT_MODEL ? 'claude-sonnet-5-5' : '')).trim();
const maxTokens = Math.max(500, Number(process.env.CLAUDE_MAX_TOKENS) || 1200);

/**
 * Fixed request settings per model. Never change "effort" from one message to the next: that can throw away the
 * prompt cache, and the whole knowledge base is then paid for again.
 * maxTokens: thinking and reply together. Too low and long replies are cut off; unused tokens are not paid for.
 * backupModel: when a safety filter declines a message, the API lets another Claude model answer in the same call.
 *   Haiku 5.5 does not have this.
 */
const MODEL_SETTINGS = {
  'claude-haiku-5-5': { effort: 'low', maxTokens, timeout: 30_000, backupModel: false },
  'claude-sonnet-5-5': { effort: 'low', maxTokens, timeout: 30_000, backupModel: true },
};
// Any other model, such as Opus: it thinks longer, so it keeps more room and time.
const OTHER_MODELS = { effort: 'low', maxTokens: 16_000, timeout: 60_000, backupModel: true };
export const modelSettings = (model) => MODEL_SETTINGS[model] ?? OTHER_MODELS;

export const config = {
  port: Number(process.env.PORT || 4000),
  mongoUri: process.env.MONGODB_URI || 'mongodb://localhost:27017/smart-inbox',
  adminToken: process.env.ADMIN_TOKEN || 'change-me',
  testRun,
  debounceInTests: false, // a test sets this to true to try the WhatsApp quiet period (services/debounce.js)
  lockRenewMs: 60_000, // how often the lock of a chat that is being answered is renewed (tests make it shorter)
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  // Public HTTPS address of this server (ngrok / cloudflared / your domain). Used to show the webhook URL.
  publicUrl: (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, ''),
  businessName: process.env.BUSINESS_NAME || 'Our business',
  claude: {
    apiKey: testRun ? '' : (process.env.ANTHROPIC_API_KEY || '').trim(),
    model: claudeModel, // every message
    escalateModel, // a second, stronger try for unsure answers, complaints and quotes; '' = none
    prices: loadPrices(process.env.CLAUDE_PRICES),
  },
  gmail: {
    enabled: on(process.env.GMAIL_ENABLED),
    clientId: process.env.GMAIL_CLIENT_ID || '',
    clientSecret: process.env.GMAIL_CLIENT_SECRET || '',
    redirectUri: process.env.GMAIL_REDIRECT_URI || 'http://localhost:4000/api/gmail/oauth/callback',
    refreshToken: process.env.GMAIL_REFRESH_TOKEN || '', // optional: normally saved by "Connect Gmail"
    pollSeconds: Math.max(15, Number(process.env.GMAIL_POLL_SECONDS || 60)),
  },
  // Which email connection to use: 'gmail' or 'imap'. Empty = IMAP when its settings are filled in, else Gmail.
  emailProvider: (process.env.EMAIL_PROVIDER || '').trim().toLowerCase(),
  // Any mailbox by IMAP (read) + SMTP (send): Spacemail, Outlook/Microsoft 365, Zoho, cPanel hosting...
  imap: {
    enabled: on(process.env.IMAP_ENABLED),
    host: process.env.IMAP_HOST || '',
    port: Number(process.env.IMAP_PORT || 993),
    secure: on(process.env.IMAP_SECURE),
    smtpHost: process.env.SMTP_HOST || process.env.IMAP_HOST || '',
    smtpPort: Number(process.env.SMTP_PORT || 465),
    smtpSecure: on(process.env.SMTP_SECURE),
    user: (process.env.EMAIL_ADDRESS || '').trim(),
    password: process.env.EMAIL_PASSWORD || '',
    fromName: process.env.EMAIL_FROM_NAME || process.env.BUSINESS_NAME || '',
    mailbox: process.env.IMAP_MAILBOX || 'INBOX',
    saveSent: on(process.env.IMAP_SAVE_SENT), // copy each reply into the Sent folder (turn off if you see doubles)
    pollSeconds: Math.max(15, Number(process.env.EMAIL_POLL_SECONDS || 60)),
  },
  // Live package prices from the booking system (JSON list). Empty = off.
  prices: {
    url: (process.env.PRICES_URL || '').trim(),
    currency: process.env.PRICES_CURRENCY || '$',
    syncMinutes: Math.max(5, Number(process.env.PRICES_SYNC_MINUTES || 30)),
  },
  whatsapp: {
    enabled: on(process.env.WHATSAPP_ENABLED),
    token: process.env.WHATSAPP_TOKEN || '',
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
    verifyToken: process.env.WHATSAPP_VERIFY_TOKEN || '',
    appSecret: process.env.WHATSAPP_APP_SECRET || '',
    apiVersion: process.env.WHATSAPP_API_VERSION || 'v24.0',
    // Approved template used to restart a chat after the 24-hour window closes (and for test sends).
    templateName: process.env.WHATSAPP_TEMPLATE_NAME || '',
    templateLang: process.env.WHATSAPP_TEMPLATE_LANG || 'en_US',
  },
};

/** True when no Claude credentials are configured: the app uses the offline rule-based brain. */
/** The models in use, for people to read: "claude-haiku-5-5 + claude-sonnet-5-5". */
export const modelNames = () => [...new Set([config.claude.model, config.claude.escalateModel])].filter(Boolean).join(' + ');
export const isDemoAI = () => !config.claude.apiKey;
