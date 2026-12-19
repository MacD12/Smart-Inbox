import mongoose from 'mongoose';
import { config, isDemoAI, modelNames } from './config.js';
import { createApp } from './app.js';
import { loadGmailCredentials, gmailActive, gmailConfigured, gmailState } from './channels/gmail.js';
import { whatsappActive } from './channels/whatsapp.js';
import { startEmailPoller } from './services/poller.js';
import { startPriceSync } from './services/priceSync.js';
import { startDebounce } from './services/debounce.js';
import { emailProvider, emailActive } from './channels/email.js';
import { imapConfigured } from './channels/imap.js';

function startupWarnings() {
  const warn = (text) => console.warn(`  ! ${text}`);
  if (config.adminToken === 'change-me') warn('ADMIN_TOKEN is still "change-me": set a long random value in backend/.env.');
  if (!imapConfigured() && (config.imap.user || config.imap.password)) warn('Email: fill in IMAP_HOST, EMAIL_ADDRESS and EMAIL_PASSWORD together to use IMAP/SMTP.');
  if (emailProvider() === 'gmail' && gmailConfigured() && !gmailActive() && config.gmail.enabled) warn('Gmail: Google keys found. Open the dashboard > Connections > "Connect Gmail".');
  if (whatsappActive()) {
    if (!config.whatsapp.verifyToken) warn('WhatsApp: WHATSAPP_VERIFY_TOKEN is empty, so Meta cannot verify the webhook.');
    if (!config.whatsapp.appSecret) warn('WhatsApp: WHATSAPP_APP_SECRET is empty, so webhook signatures are NOT checked (fine for testing, not for production).');
    if (!config.publicUrl) warn('WhatsApp: PUBLIC_URL is empty. Meta needs a public HTTPS address to reach /api/webhooks/whatsapp.');
  }
}

/** Wait for the database instead of stopping: an online database (Atlas) can be away for a moment, for example when the internet is down. */
async function connectDatabase() {
  for (;;) {
    try {
      await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 10_000, connectTimeoutMS: 10_000 });
      return;
    } catch (err) {
      if (err.name === 'MongoParseError') throw err; // a typing mistake in MONGODB_URI: waiting does not help
      const why = err.code === 8000 || err.code === 18 ? 'the user name or password in MONGODB_URI is not accepted' : `${err.message.split('\n')[0]} (Atlas: is the internet on, and is this computer allowed under Network Access?)`;
      console.error(`The database cannot be reached: ${why}. Trying again in 5 seconds.`);
      await mongoose.disconnect().catch(() => {});
      await new Promise((r) => { setTimeout(r, 5000); });
    }
  }
}

async function main() {
  await connectDatabase();
  console.log(`MongoDB connected: ${config.mongoUri.replace(/\/\/.*@/, '//***@')}`);
  await loadGmailCredentials();

  createApp().listen(config.port, (err) => {
    // The port is the lock: a second copy on this computer stops here, before it reads the mailbox.
    if (err) {
      console.error(err.code === 'EADDRINUSE'
        ? `Smart Inbox is already running on port ${config.port}, so this second copy stops. Only one copy may read the mailbox. ("pm2 list" shows the background service.)`
        : `The server could not start: ${err.message}`);
      process.exit(1);
    }
    console.log(`Smart Inbox API on http://localhost:${config.port}`);
    console.log(`AI: ${isDemoAI() ? 'offline demo brain (set ANTHROPIC_API_KEY to use Claude)' : modelNames()}`);
    const email = emailProvider() === 'imap'
      ? `IMAP/SMTP ${emailActive() ? `connected (${config.imap.user})` : imapConfigured() ? 'switched off (IMAP_ENABLED=false)' : 'not set up (fill in the IMAP settings in .env)'}`
      : `Gmail ${gmailActive() ? `connected${gmailState.account ? ` (${gmailState.account})` : ''}` : 'simulated'}`;
    console.log(`Email: ${email} | WhatsApp: ${whatsappActive() ? 'connected' : 'simulated'}`);
    startupWarnings();

    startEmailPoller();
    startPriceSync();
    startDebounce();
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
