import { Router } from 'express';
import { config } from '../config.js';
import { consumeState, connectWithCode, explainGmailError } from '../channels/gmail.js';
import { pollGmailNow } from '../services/poller.js';
import { AuditLog } from '../models/index.js';
import { asyncHandler } from '../middleware/auth.js';
import { bus } from '../services/events.js';

/**
 * Google sends the browser here after "Connect Gmail" (Connections page).
 * Public route: it is protected by the one-time `state` value created when the button was clicked.
 */
const r = Router();

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const page = (res, ok, title, text) => res.status(ok ? 200 : 400).type('html').send(`<!doctype html>
<html><head><meta charset="utf-8"><title>${esc(title)}</title></head>
<body style="font-family:system-ui,sans-serif;max-width:560px;margin:60px auto;padding:0 20px;line-height:1.55;color:#1f2937">
<h2>${ok ? '✅' : '⚠️'} ${esc(title)}</h2><p>${esc(text)}</p>
<p><a href="${esc(config.clientOrigin)}">Back to Smart Inbox</a></p></body></html>`);

r.get('/oauth/callback', asyncHandler(async (req, res) => {
  if (req.query.error) return page(res, false, 'Gmail was not connected', `Google said: ${req.query.error}. Go back to Smart Inbox → Connections and try again.`);
  if (!consumeState(String(req.query.state || ''))) {
    return page(res, false, 'This link has expired', 'The sign-in link is old, was already used, or the server restarted in between. Go back to Smart Inbox → Connections and click "Connect Gmail" again.');
  }
  try {
    const account = await connectWithCode(String(req.query.code || ''));
    await AuditLog.create({ action: 'gmail.connected', actor: 'admin', details: { account } });
    bus.emit('channels.updated', {});
    pollGmailNow(); // first check right away
    return page(res, true, 'Gmail connected', `Smart Inbox now reads and answers ${account}. New emails appear in the Inbox within a minute. You can close this tab.`);
  } catch (err) {
    console.error('[gmail] connect failed:', err.message);
    return page(res, false, 'Gmail was not connected', explainGmailError(err));
  }
}));

export default r;
