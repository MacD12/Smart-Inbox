import crypto from 'node:crypto';
import { ImapFlow } from 'imapflow';
import nodemailer from 'nodemailer';
import { simpleParser } from 'mailparser';
import { config } from '../config.js';
import { Secret } from '../models/index.js';
import { autoMailReason, stripQuoted, htmlToText } from './gmail.js';

/**
 * Email by IMAP (read) + SMTP (send): works with Spacemail, Outlook/Microsoft 365, Zoho, cPanel hosting
 * and almost any other mailbox.
 *
 * How it works:
 * - Every EMAIL_POLL_SECONDS the poller opens the inbox and reads messages that arrived after the last one
 *   handled (tracked by IMAP UID, saved in MongoDB). The first run starts "from now": old mail is not answered.
 * - Messages are read with BODY.PEEK, so the read/unread state in your mailbox is not changed.
 * - Replies are sent by SMTP in the same thread (In-Reply-To / References) and copied to the Sent folder.
 * - Newsletters, auto-replies, no-reply senders and mail from this mailbox itself are never answered.
 */

const CURSOR_KEY = 'imap.cursor';
const MAX_PER_POLL = 20;
const MAX_SOURCE_BYTES = 8 * 1024 * 1024; // very large mails are read partially (text comes first)

/** Live state, shown on the Connections page. */
export const imapState = { lastPollAt: null, lastSuccessAt: null, lastError: null, processedTotal: 0, skippedTotal: 0 };

/** Server, address and password are in .env. */
export const imapConfigured = () => !!(config.imap.host && config.imap.user && config.imap.password);
export const imapActive = () => config.imap.enabled && imapConfigured();

/** Turn connection and login errors into a sentence a person can act on. */
export function explainMailError(err, side = 'imap') {
  const where = side === 'smtp' ? `outgoing server (SMTP ${config.imap.smtpHost}:${config.imap.smtpPort})` : `incoming server (IMAP ${config.imap.host}:${config.imap.port})`;
  const text = `${err?.response || ''} ${err?.responseText || ''} ${err?.message || err}`;
  if (err?.authenticationFailed || err?.code === 'EAUTH' || /auth|login|credentials|535|password/i.test(text)) {
    return `The ${where} rejected the login. Check EMAIL_ADDRESS (your full email address) and EMAIL_PASSWORD (your mailbox password) in backend/.env.`;
  }
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(err?.code)) return `The ${where} name was not found. Check the host name in backend/.env.`;
  if (['ECONNREFUSED', 'ETIMEDOUT', 'ESOCKET', 'ECONNECTION', 'ECONNRESET'].includes(err?.code) || /timed? ?out|timeout/i.test(text)) {
    return `Could not reach the ${where}. Check the host, the port and the SECURE setting (993 and 465 need SECURE=true; 143 and 587 need SECURE=false), and that a firewall is not blocking it.`;
  }
  if (/certificate|self.signed|CERT_/i.test(text)) return `The ${where} has a certificate problem. Use the exact host name your email provider gives (for Spacemail: mail.spacemail.com).`;
  return `${side.toUpperCase()}: ${(err?.responseText || err?.message || String(err)).trim()}`;
}

function newImapClient() {
  return new ImapFlow({
    host: config.imap.host,
    port: config.imap.port,
    secure: config.imap.secure,
    auth: { user: config.imap.user, pass: config.imap.password },
    logger: false,
    connectionTimeout: 20_000,
    greetingTimeout: 20_000,
    socketTimeout: 60_000,
  });
}

/** Open the mailbox, run fn(client), always close the connection. */
async function withImap(fn) {
  const client = newImapClient();
  client.on('error', () => {}); // socket errors also reject the running command; avoid an unhandled 'error' event
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.logout().catch(() => client.close());
  }
}

let transport = null;
const smtp = () => (transport ??= nodemailer.createTransport({
  host: config.imap.smtpHost,
  port: config.imap.smtpPort,
  secure: config.imap.smtpSecure,
  auth: { user: config.imap.user, pass: config.imap.password },
  connectionTimeout: 20_000,
  greetingTimeout: 20_000,
}));

/** Live check used by the Connections page: can we log in to both servers? */
export async function checkImap() {
  if (!imapActive()) return null;
  const [imap, smtpResult] = await Promise.all([
    withImap((c) => c.status(config.imap.mailbox, { messages: true })).then(() => null, (err) => explainMailError(err, 'imap')),
    smtp().verify().then(() => null, (err) => explainMailError(err, 'smtp')),
  ]);
  const errors = [imap, smtpResult].filter(Boolean);
  return errors.length ? { ok: false, error: errors.join(' ') } : { ok: true, account: config.imap.user };
}

// ---- Reading mail ----

const asList = (v) => (Array.isArray(v) ? v : v ? String(v).split(/\s+/) : []).filter(Boolean);

/** Convert a raw email into a pipeline input. `skip` is set for mail that must not be answered. */
export async function parseRawEmail(raw, { uid, ownAddress = config.imap.user } = {}) {
  const p = await simpleParser(raw, { skipImageLinks: true, skipTextToHtml: true, skipTextLinks: true });
  const from = p.from?.value?.[0] ?? {};
  const email = String(from.address || '').toLowerCase();
  // Raw header lines (mailparser groups List-* headers under "list", so use the original lines).
  const headers = (p.headerLines ?? []).map(({ key, line }) => ({ name: key, value: line.slice(line.indexOf(':') + 1).trim() }));

  // Logos in signatures are "inline" images: they are not real attachments.
  const attachments = (p.attachments ?? []).filter((a) => !a.related && !(a.contentDisposition === 'inline' && a.cid));
  const names = attachments.map((a) => a.filename || a.contentType);
  const text = p.text || (p.html ? htmlToText(p.html) : '');
  let body = stripQuoted(text);
  if (names.length) body = `${body}\n\n[Attachments: ${names.join(', ')}]`.trim();

  const references = asList(p.references);
  const messageId = p.messageId || undefined;
  const threadRoot = references[0] || asList(p.inReplyTo)[0] || messageId;

  let skip = autoMailReason(headers, email);
  if (!skip && ownAddress && email === ownAddress.toLowerCase()) skip = 'sent from this mailbox';
  if (!skip && !email) skip = 'no sender address';

  return {
    uid,
    skip,
    input: {
      channel: 'email',
      from: { email, name: from.name && from.name.toLowerCase() !== email ? from.name : undefined },
      subject: p.subject || '',
      text: body,
      externalId: messageId || `imap:${uid}`,
      externalThreadId: threadRoot ? `mid:${threadRoot}` : undefined,
      rfcMessageId: messageId,
      rfcReferences: [...references, ...(messageId ? [messageId] : [])].join(' ') || undefined,
      ...(names.length && { needsHuman: `The email has attachments (${names.join(', ')}): a person should open them.` }),
    },
  };
}

async function loadCursor() {
  return (await Secret.findOne({ key: CURSOR_KEY }).lean())?.meta ?? null;
}
export async function saveCursor(cursor) {
  await Secret.findOneAndUpdate({ key: CURSOR_KEY }, { value: 'imap-uid-cursor', meta: cursor }, { upsert: true });
}

/**
 * New mail since the last handled message (oldest first), parsed.
 * Returns { mails, cursor }. Save each mail's uid with saveCursor() after it is processed.
 */
export async function fetchNewImap() {
  return withImap(async (client) => {
    const lock = await client.getMailboxLock(config.imap.mailbox);
    try {
      const box = client.mailbox;
      const uidValidity = String(box.uidValidity);
      let cursor = await loadCursor();
      if (!cursor || cursor.uidValidity !== uidValidity || cursor.mailbox !== config.imap.mailbox) {
        // First run (or the mailbox was rebuilt): start from now, never answer old mail.
        const last = box.exists ? (await client.fetchAll('*', { uid: true }))[0]?.uid ?? 0 : 0;
        cursor = { uidValidity, mailbox: config.imap.mailbox, lastUid: last, since: new Date() };
        await saveCursor(cursor);
        return { mails: [], cursor };
      }
      if (!box.exists || (box.uidNext && box.uidNext - 1 <= cursor.lastUid)) return { mails: [], cursor };

      // "N:*" always returns the newest message even if it is older than N, so filter by uid again.
      const list = (await client.fetchAll(`${cursor.lastUid + 1}:*`, { uid: true, size: true }, { uid: true }))
        .filter((m) => m.uid > cursor.lastUid)
        .sort((a, b) => a.uid - b.uid)
        .slice(0, MAX_PER_POLL);
      const mails = [];
      for (const m of list) {
        const [full] = await client.fetchAll(String(m.uid), { uid: true, source: m.size > MAX_SOURCE_BYTES ? { maxLength: MAX_SOURCE_BYTES } : true }, { uid: true });
        mails.push(await parseRawEmail(full.source, { uid: m.uid }));
      }
      return { mails, cursor };
    } finally {
      lock.release();
    }
  });
}

// ---- Sending ----

/** Build the reply as a raw MIME message (also used for the Sent-folder copy). */
export async function buildImapReply({ to, subject, body, html, inReplyTo, references, isReply = true }) {
  const subj = !isReply || /^re:/i.test(subject || '') ? subject : `Re: ${subject || ''}`.trim();
  const domain = config.imap.user.split('@')[1] || 'smart-inbox.local';
  const messageId = `<${crypto.randomUUID()}@${domain}>`;
  const refs = [...new Set([...asList(references), ...asList(inReplyTo)])];
  const mail = {
    from: config.imap.fromName ? { name: config.imap.fromName, address: config.imap.user } : config.imap.user,
    to,
    subject: subj,
    text: body,
    ...(html && { html }), // branded version; mail apps show it, others fall back to the text
    messageId,
    ...(inReplyTo && { inReplyTo, references: refs }),
  };
  const { message } = await nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'windows' }).sendMail(mail);
  return { raw: message, messageId };
}

let sentFolder = null;
async function saveToSent(raw) {
  await withImap(async (client) => {
    if (!sentFolder) {
      const folders = await client.list();
      sentFolder = folders.find((f) => f.specialUse === '\\Sent')?.path
        || folders.find((f) => /^(inbox[./])?sent( items| messages)?$/i.test(f.path))?.path
        || 'Sent';
    }
    await client.append(sentFolder, raw, ['\\Seen']);
  });
}

export async function sendImapReply({ to, subject, body, html, inReplyTo, references, isReply = true }) {
  if (!imapActive() || config.testRun) return { simulated: true, id: `sim-mail-${Date.now()}` };
  const { raw, messageId } = await buildImapReply({ to, subject, body, html, inReplyTo, references, isReply });
  try {
    await smtp().sendMail({ envelope: { from: config.imap.user, to }, raw });
  } catch (err) {
    transport = null; // reconnect next time
    throw new Error(explainMailError(err, 'smtp'));
  }
  if (config.imap.saveSent) {
    saveToSent(raw).catch((err) => console.warn('[email] reply sent, but saving a copy to the Sent folder failed:', explainMailError(err, 'imap')));
  }
  return { id: messageId };
}

/** "Send a test email" on the Connections page. */
export async function sendImapTest(to) {
  return sendImapReply({
    to,
    subject: 'Smart Inbox test',
    isReply: false,
    body: `This is a test email from Smart Inbox.\n\nIf you can read this, sending through ${config.imap.smtpHost} works.`,
  });
}
