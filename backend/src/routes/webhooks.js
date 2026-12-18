import { Router } from 'express';
import express from 'express';
import { config } from '../config.js';
import { verifySignature, parseWebhook, parseStatuses, whatsappState } from '../channels/whatsapp.js';
import { receiveInbound, continueInbound, applyDeliveryStatus } from '../services/pipeline.js';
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

// Incoming messages and delivery statuses. Save them (fast), answer 200, then do the slow AI work. When saving
// fails we answer 500, and Meta sends the same call again later: no message is lost, and none is saved twice.
r.post('/whatsapp', express.raw({ type: '*/*', limit: '2mb' }), async (req, res) => {
  if (!verifySignature(req.body, req.get('x-hub-signature-256'))) {
    console.warn('[whatsapp] webhook rejected: bad signature (check WHATSAPP_APP_SECRET)');
    whatsappState.lastError = 'A webhook call was rejected because its signature did not match WHATSAPP_APP_SECRET.';
    return res.sendStatus(401);
  }
  let payload;
  try { payload = JSON.parse(req.body.toString('utf8')); } catch { return res.sendStatus(400); }

  whatsappState.lastWebhookAt = new Date();
  const statuses = parseStatuses(payload);
  const messages = parseWebhook(payload);
  const failed = (err) => {
    whatsappState.lastError = `Processing failed: ${err.message}`;
    console.error('[whatsapp] processing failed:', err);
  };
  const received = [];
  let saved = true;
  try {
    for (const s of statuses) { await applyDeliveryStatus(s); whatsappState.statusUpdates += 1; }
    for (const msg of messages) {
      const one = await receiveInbound(msg);
      if (one) { received.push(one); whatsappState.received += 1; }
    }
  } catch (err) {
    saved = false;
    failed(err);
  }
  res.sendStatus(saved ? 200 : 500);

  // One at a time, in order. What was saved is answered even when a later message failed: Meta's retry skips it.
  for (const one of received) await continueInbound(one).catch(failed);
  bus.emit('channels.updated', {});
});

export default r;
