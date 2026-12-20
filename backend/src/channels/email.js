import { config } from '../config.js';
import { gmailActive, gmailState, sendEmailReply } from './gmail.js';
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

/** A reply in the branded layout and signature from Settings (HTML + plain text). Used for sending and for the preview in the Inbox, so both are the same. */
async function brandedEmail({ body, language }) {
  const settings = await Setting.get();
  return renderEmail({ body, branding: settings.emailBranding, language, fallbackName: config.businessName });
}

/** What the customer gets when this reply is sent: for looking only, nothing is sent or saved. html is null when the layout is switched off. */
export async function previewEmail({ to, subject, body, language }) {
  const { text, html } = await brandedEmail({ body, language });
  const imap = emailProvider() === 'imap';
  const address = imap ? config.imap.user : gmailState.account;
  return {
    from: address ? (imap && config.imap.fromName ? `${config.imap.fromName} <${address}>` : address) : null,
    to,
    subject: /^re:/i.test(subject || '') ? subject : `Re: ${subject || ''}`.trim(), // as in buildImapReply() and buildReplyMime()
    html,
    text,
  };
}

/** Send a reply through whichever email connection is active (simulated when none is). */
export async function sendEmail({ language, ...args }) {
  const { text, html } = await brandedEmail({ body: args.body, language });
  const mail = { ...args, body: text, html };
  return emailProvider() === 'imap' ? sendImapReply(mail) : sendEmailReply(mail);
}
