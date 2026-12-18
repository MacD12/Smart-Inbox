import { Router } from 'express';
import express from 'express';
import { config } from '../config.js';
import { verifySignature, parseWebhook, parseStatuses, whatsappState } from '../channels/whatsapp.js';
import { processInbound, applyDeliveryStatus } from '../services/pipeline.js';
import { bus } from '../services/events.js';

const r = Router();

// Meta calls this once when you save the webhook URL in the Meta app ("Verify and save").
r.get('/whatsapp', (req, res) => {
  const { 'hub.mode': mode, 'hub.verify_token': token, 'hub.challenge': challenge } = req.query;
  if (mode === 'subscribe' && config.whatsapp.verifyToken && token === config.whatsapp.verifyToken) {
    console.log('[whatsapp] webhook verified by Meta');
    return res.status(200).type('text').send(String(challenge));
  }
  console.warn('[whatsapp] webhook verification failed: the verify token does not match WHATSAPP_VERIFY_TOKEN');
  res.sendStatus(403);
});

// Incoming messages and delivery statuses. Answer 200 fast, then process (Meta retries slow or failed calls).
r.post('/whatsapp', express.raw({ type: '*/*', limit: '2mb' }), (req, res) => {
  if (!verifySignature(req.body, req.get('x-hub-signature-256'))) {
    console.warn('[whatsapp] webhook rejected: bad signature (check WHATSAPP_APP_SECRET)');
    whatsappState.lastError = 'A webhook call was rejected because its signature did not match WHATSAPP_APP_SECRET.';
    return res.sendStatus(401);
  }
  let payload;
  try { payload = JSON.parse(req.body.toString('utf8')); } catch { return res.sendStatus(400); }
  res.sendStatus(200);

  whatsappState.lastWebhookAt = new Date();
  const statuses = parseStatuses(payload);
  const messages = parseWebhook(payload);
  // One at a time, in order: two quick messages from a new customer must not create two conversations.
  (async () => {
    for (const s of statuses) { whatsappState.statusUpdates += 1; await applyDeliveryStatus(s); }
    for (const msg of messages) { whatsappState.received += 1; await processInbound(msg); }
  })()
    .catch((err) => {
      whatsappState.lastError = `Processing failed: ${err.message}`;
      console.error('[whatsapp] processing failed:', err);
    })
    .finally(() => bus.emit('channels.updated', {}));
});

export default r;
