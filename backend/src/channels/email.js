import { config } from '../config.js';
import { gmailActive, sendEmailReply } from './gmail.js';
import { imapConfigured, imapActive, sendImapReply } from './imap.js';
import { Setting } from '../models/index.js';
import { renderEmail } from '../services/emailTemplate.js';

/**
 * One email channel, two ways to connect it:
 * - 'gmail': Gmail / Google Workspace through the Gmail API ("Connect Gmail" button)
 * - 'imap':  any other mailbox (Spacemail, Outlook, Zoho, cPanel...) through IMAP + SMTP
 * EMAIL_PROVIDER picks one; when it is empty, IMAP is used as soon as its settings are filled in.
 */
export function emailProvider() {
  if (config.emailProvider === 'gmail' || config.emailProvider === 'imap') return config.emailProvider;
  return imapConfigured() ? 'imap' : 'gmail';
}

export const emailActive = () => (emailProvider() === 'imap' ? imapActive() : gmailActive());

/**
 * Send a reply through whichever email connection is active (simulated when none is).
 * The reply is wrapped in the branded layout and signature from Settings (HTML + plain text).
 */
export async function sendEmail({ language, ...args }) {
  const settings = await Setting.get();
  const { text, html } = renderEmail({ body: args.body, branding: settings.emailBranding, language, fallbackName: config.businessName });
  const mail = { ...args, body: text, html };
  return emailProvider() === 'imap' ? sendImapReply(mail) : sendEmailReply(mail);
}
