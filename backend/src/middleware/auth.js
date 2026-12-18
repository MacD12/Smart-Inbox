import crypto from 'node:crypto';
import { config } from '../config.js';

const same = (a = '', b = '') => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Simple admin-token auth for the dashboard API. Replace with your SSO / JWT in production. */
export function requireAdmin(req, res, next) {
  const token = req.get('x-admin-token') || req.query.token; // query param only for EventSource (SSE)
  if (!same(String(token || ''), config.adminToken)) return res.status(401).json({ error: 'Unauthorized' });
  next();
}

export const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
