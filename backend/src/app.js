import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { rateLimit } from 'express-rate-limit';
import { ZodError } from 'zod';
import { config } from './config.js';
import { requireAdmin } from './middleware/auth.js';
import { bus } from './services/events.js';
import conversations from './routes/conversations.js';
import knowledge from './routes/knowledge.js';
import settings from './routes/settings.js';
import stats from './routes/stats.js';
import tasks from './routes/tasks.js';
import webhooks from './routes/webhooks.js';
import simulate from './routes/simulate.js';
import gmail from './routes/gmail.js';
import channels from './routes/channels.js';
import agent from './routes/agent.js';
import brain from './routes/brain.js';
import publicPages from './routes/publicPages.js';

// Never write the admin token into the request log: the live-updates URL carries it as ?token=
// (browsers cannot send headers on an EventSource connection). Meta sends the webhook's verify token the same way, as hub.verify_token and hub_verify_token.
export const redactUrl = (url = '') => url.replace(/([?&](?:hub[._]verify_)?token=)[^&]*/gi, '$1[hidden]');
morgan.token('url', (req) => redactUrl(req.originalUrl || req.url));

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  // Pictures from https addresses: the email previews show the logo from its public address, as a mail app does.
  app.use(helmet({ contentSecurityPolicy: { directives: { 'img-src': ["'self'", 'data:', 'https:'] } } }));
  app.use(cors({ origin: config.clientOrigin }));
  if (process.env.NODE_ENV !== 'test') app.use(morgan('dev'));

  // Webhooks first: they need the raw body for signature checks.
  app.use('/api/webhooks', rateLimit({ windowMs: 60_000, limit: 600 }), webhooks);

  app.use(express.json({ limit: '1mb' }));
  app.get('/api/health', (_req, res) => res.json({ ok: true }));
  app.use('/api/gmail', gmail);

  const api = express.Router();
  api.use(rateLimit({ windowMs: 60_000, limit: 300 }));
  api.use(requireAdmin);
  api.use('/conversations', conversations);
  api.use('/knowledge', knowledge);
  api.use('/settings', settings);
  api.use('/stats', stats);
  api.use('/tasks', tasks);
  api.use('/simulate', simulate);
  api.use('/channels', channels);
  api.use('/agent', agent);
  api.use('/brain', brain);

  // Live updates for the dashboard (Server-Sent Events)
  api.get('/events', (req, res) => {
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.flushHeaders();
    const send = (type) => (data) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`);
    const onUpdate = send('conversation.updated');
    const onAlert = send('alert');
    const onChannels = send('channels.updated');
    const onAiCall = send('ai.call');
    const onAiStatus = () => send('ai.status')({});
    bus.on('conversation.updated', onUpdate);
    bus.on('alert', onAlert);
    bus.on('channels.updated', onChannels);
    bus.on('ai.call', onAiCall);
    bus.on('ai.status', onAiStatus);
    const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
    req.on('close', () => { clearInterval(ping); bus.off('conversation.updated', onUpdate); bus.off('alert', onAlert); bus.off('channels.updated', onChannels); bus.off('ai.call', onAiCall); bus.off('ai.status', onAiStatus); });
  });

  app.use('/api', api);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));

  app.use(publicPages); // /privacy and /data-deletion: before the dashboard, which answers every other address

  // Production: serve the built React app (frontend/dist) from the same server.
  const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../frontend/dist');
  if (fs.existsSync(dist)) {
    app.use(express.static(dist));
    app.get(/^(?!\/api).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }

  app.use((_req, res) => res.status(404).json({ error: 'Not found' }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err instanceof ZodError) return res.status(400).json({ error: 'Validation failed', issues: err.issues });
    if (err?.name === 'CastError') return res.status(400).json({ error: 'Invalid id' });
    console.error(err);
    res.status(500).json({ error: 'Internal server error' });
  });
  return app;
}
