import crypto from 'node:crypto';
import { google } from 'googleapis';
import { config } from '../config.js';
import { Secret } from '../models/index.js';

/**
 * Gmail via the official Gmail API (OAuth2).
 *
 * How it works:
 * - "Connect Gmail" on the Connections page sends you to Google; the callback saves a refresh token in MongoDB.
 * - Every GMAIL_POLL_SECONDS the poller (services/poller.js) asks Gmail for new inbox mail that does not yet
 *   carry the "SmartInbox" label, processes it, then adds the label. Your read/unread state is not touched.
 * - Newsletters, auto-replies and no-reply senders are labelled but never answered (prevents mail loops).
 */

const SCOPES = ['https://www.googleapis.com/auth/gmail.modify']; // read, label and send
export const LABEL = 'SmartInbox';
const SECRET_KEY = 'gmail';
const BACKLOG_DAYS = 3; // never look further back than this (e.g. after the server was off)

/** Live state, shown on the Connections page. */
export const gmailState = {
  refreshToken: '',
  account: '',
  connectedAt: null,
  source: null, // 'dashboard' | 'env'
  lastPollAt: null,
  lastSuccessAt: null,
  lastError: null,
  processedTotal: 0,
  skippedTotal: 0,
};

let client = null;
let labelId = null;
const reset = () => { client = null; labelId = null; };
const oauth = () => new google.auth.OAuth2(config.gmail.clientId, config.gmail.clientSecret, config.gmail.redirectUri);

/** Google client ID + secret are in .env (the "Connect Gmail" button can work). */
export const gmailConfigured = () => !!(config.gmail.clientId && config.gmail.clientSecret);
/** Fully connected: real emails are read and sent. Otherwise sending is simulated. */
export const gmailActive = () => config.gmail.enabled && gmailConfigured() && !!gmailState.refreshToken;

function api() {
  if (client) return client;
  const auth = oauth();
  auth.setCredentials({ refresh_token: gmailState.refreshToken });
  client = google.gmail({ version: 'v1', auth });
  return client;
}

/** Turn Google errors into a sentence a person can act on. */
export function explainGmailError(err) {
  const data = err?.response?.data;
  const raw = (typeof data?.error === 'string' ? `${data.error} ${data.error_description || ''}` : data?.error?.message) || err?.message || String(err);
  if (/invalid_grant/i.test(raw)) {
    return 'Google no longer accepts the saved Gmail login (invalid_grant). This happens every 7 days while your Google app is in "Testing", or after a password change. Click "Connect Gmail" again.';
  }
  if (/invalid_client/i.test(raw)) return 'GMAIL_CLIENT_ID or GMAIL_CLIENT_SECRET in backend/.env is wrong.';
  if (/redirect_uri_mismatch/i.test(raw)) return `The redirect URI does not match. In Google Cloud, add exactly: ${config.gmail.redirectUri}`;
  if (/has not been used|is disabled|accessNotConfigured/i.test(raw)) return 'The Gmail API is not enabled in your Google Cloud project. Enable it, wait a minute, then try again.';
  if (/insufficient/i.test(raw)) return 'Gmail permission was not granted. Click "Connect Gmail" again and tick the Gmail box on the Google screen.';
  return raw.trim();
}

/** Load the saved refresh token (from "Connect Gmail") or the one in .env. Call once after MongoDB connects. */
export async function loadGmailCredentials() {
  const saved = await Secret.findOne({ key: SECRET_KEY }).lean();
  if (saved) {
    Object.assign(gmailState, { refreshToken: saved.value, account: saved.meta?.account || '', connectedAt: saved.meta?.connectedAt || saved.createdAt, source: 'dashboard' });
  } else if (config.gmail.refreshToken) {
    Object.assign(gmailState, { refreshToken: config.gmail.refreshToken, connectedAt: null, source: 'env' });
  } else {
    Object.assign(gmailState, { refreshToken: '', account: '', connectedAt: null, source: null });
  }
  reset();
}

// ---- OAuth ("Connect Gmail") ----

const pendingStates = new Map(); // state -> expiry time; protects the callback against forged requests

export function getAuthUrl() {
  const now = Date.now();
  for (const [k, exp] of pendingStates) if (exp < now) pendingStates.delete(k);
  const state = crypto.randomBytes(16).toString('hex');
  pendingStates.set(state, now + 10 * 60 * 1000);
  return oauth().generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: SCOPES, state });
}

export function consumeState(state) {
  const exp = pendingStates.get(state);
  pendingStates.delete(state);
  return !!exp && exp > Date.now();
}

/** Exchange the code from Google's redirect, check access works, and save the refresh token. */
export async function connectWithCode(code) {
  const auth = oauth();
  const { tokens } = await auth.getToken(code);
  if (!tokens.refresh_token) {
    throw new Error('Google did not send a long-term login. Open https://myaccount.google.com/permissions, remove this app, then click "Connect Gmail" again.');
  }
  if (tokens.scope && !tokens.scope.includes('gmail.modify')) {
    throw new Error('Gmail permission was not granted. Click "Connect Gmail" again and tick the Gmail box on the Google screen.');
  }
  auth.setCredentials(tokens);
  const { data } = await google.gmail({ version: 'v1', auth }).users.getProfile({ userId: 'me' });
  const connectedAt = new Date();
  await Secret.findOneAndUpdate(
    { key: SECRET_KEY },
    { value: tokens.refresh_token, meta: { account: data.emailAddress, connectedAt } },
    { upsert: true },
  );
  Object.assign(gmailState, { refreshToken: tokens.refresh_token, account: data.emailAddress, connectedAt, source: 'dashboard', lastError: null });
  reset();
  return data.emailAddress;
}

export async function disconnectGmail() {
  const { refreshToken, source } = gmailState;
  await Secret.deleteOne({ key: SECRET_KEY });
  if (refreshToken && source === 'dashboard') await oauth().revokeToken(refreshToken).catch(() => {});
  Object.assign(gmailState, { refreshToken: '', account: '', connectedAt: null, source: null, lastError: null });
  reset();
}

/** Live check used by the Connections page. */
export async function checkGmail() {
  if (!gmailActive()) return null;
  try {
    const { data } = await api().users.getProfile({ userId: 'me' });
    gmailState.account = data.emailAddress;
    return { ok: true, account: data.emailAddress };
  } catch (err) {
    return { ok: false, error: explainGmailError(err) };
  }
}

// ---- Reading mail ----

const header = (headers, name) => headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value;

function walk(part, out = []) {
  if (!part) return out;
  out.push(part);
  for (const p of part.parts ?? []) walk(p, out);
  return out;
}

export function htmlToText(html) {
  return html
    .replace(/<(style|script|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h\d|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Plain text of an email (prefers text/plain, falls back to HTML), plus attachment names. */
export function decodeBody(payload) {
  const parts = walk(payload);
  const body = parts.filter((p) => !p.filename);
  const plain = body.find((p) => p.mimeType === 'text/plain' && p.body?.data);
  const html = body.find((p) => p.mimeType === 'text/html' && p.body?.data);
  const decode = (p) => Buffer.from(p.body.data, 'base64url').toString('utf8');
  const text = plain ? decode(plain) : html ? htmlToText(decode(html)) : '';
  const attachments = parts.filter((p) => p.filename).map((p) => p.filename);
  return { text, attachments };
}

/** Strip quoted history ("On ... wrote:", Outlook headers, "> " lines) so the AI sees only the new part. */
export function stripQuoted(text) {
  const t = String(text || '').replace(/\r\n/g, '\n');
  const markers = [
    /\n[ \t]*On [^\n]*(\n[^\n]*)?wrote:[ \t]*(\n|$)/, // Gmail / Apple Mail (may wrap over two lines)
    /\n-{2,} ?Original Message ?-{2,}/i, // Outlook (old)
    /\n_{5,}[ \t]*\n(From|Von|De): /, // Outlook (new)
    /\nFrom: [^\n]+\n(Sent|Date): /, // Outlook / others
  ];
  let cut = t.length;
  for (const rx of markers) {
    const i = t.search(rx);
    if (i > 0 && i < cut) cut = i;
  }
  return t.slice(0, cut).split('\n').filter((line) => !line.startsWith('>')).join('\n').trim();
}

/** Why an email must never get an automatic answer (null = it is a normal email from a person). */
export function autoMailReason(headers, email) {
  const auto = header(headers, 'Auto-Submitted');
  if (auto && auto.trim().toLowerCase() !== 'no') return 'automatic reply (out of office / auto-responder)';
  if (header(headers, 'X-Autoreply') || header(headers, 'X-Autorespond')) return 'automatic reply (out of office / auto-responder)';
  if (/multipart\/report/i.test(header(headers, 'Content-Type') || '') || header(headers, 'X-Failed-Recipients')) return 'delivery failure report (bounce)';
  if (/^(bulk|junk|list|auto_reply)$/i.test((header(headers, 'Precedence') || '').trim())) return 'bulk or mailing-list mail';
  if (header(headers, 'List-Unsubscribe') || header(headers, 'List-Id')) return 'newsletter or mailing list';
  const local = String(email || '').split('@')[0];
  if (/^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?)([._+-]|$)/i.test(local)) return 'no-reply or system sender';
  return null;
}

/** Convert a Gmail API message into a pipeline input. `skip` is set for mail that must not be answered. */
export function parseGmailMessage(msg) {
  const h = msg.payload?.headers ?? [];
  const fromRaw = header(h, 'From') || '';
  const email = (fromRaw.match(/<([^>]+)>/)?.[1] || fromRaw).trim().toLowerCase();
  const name = fromRaw.replace(/<[^>]+>/, '').replace(/"/g, '').trim();
  const { text, attachments } = decodeBody(msg.payload ?? {});
  let body = stripQuoted(text) || (msg.snippet ?? '');
  if (attachments.length) body = `${body}\n\n[Attachments: ${attachments.join(', ')}]`.trim();
  return {
    gmailId: msg.id,
    skip: autoMailReason(h, email),
    input: {
      channel: 'email',
      from: { email, name: name && name.toLowerCase() !== email ? name : undefined },
      subject: header(h, 'Subject') || '',
      text: body,
      externalId: msg.id,
      externalThreadId: msg.threadId,
      rfcMessageId: header(h, 'Message-ID'),
      ...(attachments.length && { needsHuman: `The email has attachments (${attachments.join(', ')}): a person should open them.` }),
    },
  };
}

/** Gmail search for mail the agent has not handled yet. */
export function searchQuery(now = new Date()) {
  const floor = now.getTime() - BACKLOG_DAYS * 24 * 3600 * 1000;
  const since = Math.max(floor, gmailState.connectedAt ? new Date(gmailState.connectedAt).getTime() : 0);
  return `in:inbox -label:${LABEL} -from:me -category:promotions -category:social -category:forums after:${Math.floor(since / 1000)}`;
}

async function ensureLabel() {
  if (labelId) return labelId;
  const { data } = await api().users.labels.list({ userId: 'me' });
  labelId = data.labels?.find((l) => l.name === LABEL)?.id;
  if (!labelId) {
    const created = await api().users.labels.create({
      userId: 'me',
      requestBody: { name: LABEL, labelListVisibility: 'labelShow', messageListVisibility: 'show' },
    });
    labelId = created.data.id;
  }
  return labelId;
}

/** New inbox mail (oldest first), parsed. Call markHandled(gmailId) after each one is processed. */
export async function fetchNew(max = 20) {
  await ensureLabel();
  const { data } = await api().users.messages.list({ userId: 'me', q: searchQuery(), maxResults: max });
  const out = [];
  for (const { id } of [...(data.messages ?? [])].reverse()) {
    const { data: msg } = await api().users.messages.get({ userId: 'me', id, format: 'full' });
    out.push(parseGmailMessage(msg));
  }
  return out;
}

export async function markHandled(gmailId) {
  await api().users.messages.modify({ userId: 'me', id: gmailId, requestBody: { addLabelIds: [await ensureLabel()] } });
}

// ---- Sending ----

/** RFC 2047: non-English subjects (Sinhala, Tamil...) must be encoded in mail headers. */
export const encodeHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);

const b64Lines = (s) => Buffer.from(s, 'utf8').toString('base64').replace(/.{76}/g, '$&\r\n');

/** Raw reply email: plain text only, or plain text + branded HTML (multipart/alternative). */
export function buildReplyMime({ to, subject, body, html, inReplyTo }) {
  const subj = /^re:/i.test(subject || '') ? subject : `Re: ${subject || ''}`.trim();
  const headers = [
    `To: ${to}`,
    `Subject: ${encodeHeader(subj)}`,
    'MIME-Version: 1.0',
    ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`, `References: ${inReplyTo}`] : []),
  ];
  if (!html) {
    return [...headers, 'Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64', '', b64Lines(body)].join('\r\n');
  }
  const boundary = `alt_${crypto.randomUUID().replace(/-/g, '')}`;
  return [
    ...headers,
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    b64Lines(body),
    `--${boundary}`,
    'Content-Type: text/html; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
    '',
    b64Lines(html),
    `--${boundary}--`,
    '',
  ].join('\r\n');
}

export async function sendEmailReply({ to, subject, body, html, threadId, inReplyTo }) {
  if (!gmailActive() || config.testRun) return { simulated: true, id: `sim-mail-${Date.now()}` };
  const raw = Buffer.from(buildReplyMime({ to, subject, body, html, inReplyTo })).toString('base64url');
  try {
    // Conversations that came in by IMAP have a non-Gmail thread id ("mid:..."): Gmail must not see it.
    const gmailThread = threadId && !String(threadId).startsWith('mid:') ? threadId : undefined;
    const { data } = await api().users.messages.send({ userId: 'me', requestBody: { raw, threadId: gmailThread } });
    return { id: data.id };
  } catch (err) {
    throw new Error(explainGmailError(err));
  }
}
