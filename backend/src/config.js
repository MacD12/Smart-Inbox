import 'dotenv/config';

/** Channel switches default to ON: a channel starts working as soon as its credentials are filled in. */
const on = (v) => String(v ?? 'true').trim().toLowerCase() !== 'false';
// Set by "node --test": tests never send real email or WhatsApp messages and never call Claude (which costs
// money), even with a live mailbox and key in .env.
const testRun = Boolean(process.env.NODE_TEST_CONTEXT);

export const config = {
  port: Number(process.env.PORT || 4000),
  mongoUri: process.env.MONGODB_URI || 'mongodb://localhost:27017/smart-inbox',
  adminToken: process.env.ADMIN_TOKEN || 'change-me',
  testRun,
  clientOrigin: process.env.CLIENT_ORIGIN || 'http://localhost:5173',
  // Public HTTPS address of this server (ngrok / cloudflared / your domain). Used to show the webhook URL.
  publicUrl: (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, ''),
  businessName: process.env.BUSINESS_NAME || 'Our business',
  claude: {
    apiKey: testRun ? '' : (process.env.ANTHROPIC_API_KEY || '').trim(),
    model: process.env.CLAUDE_MODEL || 'claude-opus-5-5',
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
export const isDemoAI = () => !config.claude.apiKey;
