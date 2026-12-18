import crypto from 'node:crypto';
import { config } from '../config.js';

/**
 * WhatsApp Business Cloud API (official Meta API).
 * Docs: https://developers.facebook.com/docs/whatsapp/cloud-api
 *
 * Inbound: Meta calls POST /api/webhooks/whatsapp for every customer message and every delivery status.
 * Outbound: free-form text inside the 24-hour window; an approved template outside it.
 */

const graphUrl = (path) => `https://graph.facebook.com/${config.whatsapp.apiVersion}/${path}`;

/** Access token + phone number ID are in .env. Otherwise sending is simulated. */
export const whatsappConfigured = () => !!(config.whatsapp.token && config.whatsapp.phoneNumberId);
export const whatsappActive = () => config.whatsapp.enabled && whatsappConfigured();

/** Live state, shown on the Connections page. */
export const whatsappState = { lastWebhookAt: null, received: 0, statusUpdates: 0, lastError: null };

const HINTS = {
  190: 'The WhatsApp access token is invalid or expired. Temporary tokens last 24 hours: create a permanent System User token and put it in WHATSAPP_TOKEN.',
  100: 'Meta rejected the request. Check WHATSAPP_PHONE_NUMBER_ID (it is the Phone number ID, not the phone number).',
  131030: 'This number is not on your test recipient list. In Meta: WhatsApp > API Setup > "To", add and verify the number.',
  131047: 'More than 24 hours have passed since the customer\'s last message, so only an approved template can be sent.',
  131026: 'WhatsApp could not deliver this message (the number may not use WhatsApp, or has an old app version).',
  131056: 'Too many messages to this number in a short time. Wait a little and try again.',
  132001: 'Template not found: WHATSAPP_TEMPLATE_NAME and WHATSAPP_TEMPLATE_LANG must match an approved template exactly.',
  131031: 'Your WhatsApp Business account is locked or restricted. Check WhatsApp Manager.',
  133010: 'This phone number is not registered with the Cloud API yet. Finish registration in WhatsApp Manager.',
  368: 'Your WhatsApp account is temporarily blocked for a policy reason. Check WhatsApp Manager.',
};

/** Turn a Meta error object into a sentence a person can act on. */
export function explainWhatsAppError(e, status) {
  const code = e?.code;
  const detail = e?.error_data?.details || e?.message || e?.title || (status ? `HTTP ${status}` : 'unknown error');
  return HINTS[code] ? `${HINTS[code]} (${code}: ${detail})` : `${detail}${code ? ` (code ${code})` : ''}`;
}

async function graph(path, { method = 'GET', body } = {}) {
  const res = await fetch(graphUrl(path), {
    method,
    headers: { Authorization: `Bearer ${config.whatsapp.token}`, ...(body && { 'Content-Type': 'application/json' }) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(explainWhatsAppError(data?.error, res.status));
  return data;
}

export async function sendWhatsAppText(toPhone, body) {
  if (!whatsappActive() || config.testRun) return { simulated: true, id: `sim-wa-${Date.now()}` };
  const data = await graph(`${config.whatsapp.phoneNumberId}/messages`, {
    method: 'POST',
    body: { messaging_product: 'whatsapp', recipient_type: 'individual', to: toPhone, type: 'text', text: { preview_url: false, body } },
  });
  return { id: data.messages?.[0]?.id };
}

/** Approved template message: the only kind allowed outside the 24-hour window. */
export async function sendWhatsAppTemplate(toPhone, { name = config.whatsapp.templateName, lang = config.whatsapp.templateLang, params = [] } = {}) {
  if (!name) throw new Error('No template set. Put an approved template name in WHATSAPP_TEMPLATE_NAME in backend/.env.');
  if (!whatsappActive() || config.testRun) return { simulated: true, id: `sim-wa-${Date.now()}` };
  const template = { name, language: { code: lang } };
  if (params.length) template.components = [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text: String(text) })) }];
  const data = await graph(`${config.whatsapp.phoneNumberId}/messages`, {
    method: 'POST',
    body: { messaging_product: 'whatsapp', to: toPhone, type: 'template', template },
  });
  return { id: data.messages?.[0]?.id };
}

/** Live check used by the Connections page: is the token valid and the number ID right? */
export async function checkWhatsApp() {
  if (!whatsappActive()) return null;
  try {
    const d = await graph(`${config.whatsapp.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`);
    return { ok: true, phone: d.display_phone_number, name: d.verified_name, quality: d.quality_rating };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/** Verify the X-Hub-Signature-256 header Meta adds to every webhook call. */
export function verifySignature(rawBody, signatureHeader) {
  if (!config.whatsapp.appSecret) return true; // not configured (dev): a warning is printed at startup
  if (!Buffer.isBuffer(rawBody) || !signatureHeader?.startsWith('sha256=')) return false;
  const expected = crypto.createHmac('sha256', config.whatsapp.appSecret).update(rawBody).digest('hex');
  const given = signatureHeader.slice(7);
  return given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

const IGNORED_TYPES = new Set(['reaction', 'unsupported', 'system', 'request_welcome', 'ephemeral', 'errors']);
const MEDIA_LABEL = { image: 'image', video: 'video', document: 'document', sticker: 'sticker' };

/** Text the AI and the dashboard see for one incoming WhatsApp message, or null to ignore it. */
function describe(m) {
  switch (m.type) {
    case 'text': return { text: m.text?.body };
    case 'button': return { text: m.button?.text };
    case 'interactive': return { text: m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || m.interactive?.nfm_reply?.body };
    case 'image': case 'video': case 'document': case 'sticker': {
      const media = m[m.type] ?? {};
      const label = media.filename ? `${MEDIA_LABEL[m.type]}: ${media.filename}` : MEDIA_LABEL[m.type];
      return {
        text: media.caption ? `${media.caption}\n\n[${label} attached]` : `[${label} received]`,
        needsHuman: `The customer sent a ${MEDIA_LABEL[m.type]}: a person should look at it in WhatsApp.`,
      };
    }
    case 'audio': return { text: '[voice message received]', needsHuman: 'Voice message: a person should listen to it in WhatsApp.' };
    case 'location': {
      const l = m.location ?? {};
      const place = [l.name, l.address].filter(Boolean).join(', ');
      return { text: `[location] ${place ? `${place} ` : ''}(${l.latitude}, ${l.longitude})`, needsHuman: 'The customer shared a location.' };
    }
    case 'contacts': {
      const names = (m.contacts ?? []).map((c) => c.name?.formatted_name).filter(Boolean).join(', ');
      return { text: `[contact card] ${names}`.trim(), needsHuman: 'The customer shared a contact card.' };
    }
    default:
      if (IGNORED_TYPES.has(m.type)) return null; // reactions (👍) etc. must not trigger a reply
      return { text: `[${m.type} message received]`, needsHuman: `Unsupported WhatsApp message type "${m.type}".` };
  }
}

/** Customer messages in a webhook payload, ready for processInbound(). */
export function parseWebhook(payload) {
  const out = [];
  for (const entry of payload?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value ?? {};
      const names = Object.fromEntries((value.contacts ?? []).map((c) => [c.wa_id, c.profile?.name]));
      for (const m of value.messages ?? []) {
        const d = describe(m);
        if (!d?.text) continue;
        out.push({
          channel: 'whatsapp', from: { phone: m.from, name: names[m.from] }, text: d.text,
          externalId: m.id, externalThreadId: m.from, ...(d.needsHuman && { needsHuman: d.needsHuman }),
        });
      }
    }
  }
  return out;
}

/** Delivery updates (sent / delivered / read / failed) for messages we sent. */
export function parseStatuses(payload) {
  const out = [];
  for (const entry of payload?.entry ?? []) {
    for (const change of entry.changes ?? []) {
      for (const s of change.value?.statuses ?? []) {
        if (!['sent', 'delivered', 'read', 'failed'].includes(s.status)) continue;
        out.push({ externalId: s.id, status: s.status, error: s.errors?.length ? explainWhatsAppError(s.errors[0]) : undefined });
      }
    }
  }
  return out;
}
