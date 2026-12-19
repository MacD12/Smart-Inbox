import { Router } from 'express';
import { z } from 'zod';
import { KnowledgeItem, Setting } from '../models/index.js';
import { asyncHandler } from '../middleware/auth.js';
import { PRICE_SOURCE, expandPrices, getPriceItems, getPriceStatus, priceTokenError, syncPrices } from '../services/priceSync.js';

const r = Router();
const body = z.object({
  title: z.string().trim().min(1).max(200),
  content: z.string().trim().min(1).max(5000),
  // Empty and repeated tags are dropped ("Wifi" and "wifi" are the same tag).
  tags: z.array(z.string().trim()).max(20).default([])
    .transform((tags) => tags.filter((tag, i) => tag && tags.findIndex((x) => x.toLowerCase() === tag.toLowerCase()) === i)),
  active: z.boolean().default(true),
  section: z.string().trim().max(80).default(''),
  handoff: z.boolean().default(false),
});

// Each item comes with "preview": its text as customers see it, with live prices filled in.
r.get('/', asyncHandler(async (_req, res) => {
  const [items, prices] = await Promise.all([KnowledgeItem.find().sort({ section: 1, title: 1 }).lean(), getPriceItems()]);
  res.json(items.map((k) => ({ ...k, preview: k.content.includes('{{') ? expandPrices(k.content, prices) : null })));
}));

r.get('/conflicts', asyncHandler(async (_req, res) => res.json((await Setting.get()).websiteConflicts)));

// ---- Live prices (PRICES_URL) ----
r.get('/prices', asyncHandler(async (_req, res) => res.json(await getPriceStatus())));
r.post('/prices/sync', asyncHandler(async (_req, res) => res.json(await syncPrices())));

r.post('/', asyncHandler(async (req, res) => {
  const data = body.parse(req.body);
  const tokenError = await priceTokenError(data.content);
  if (tokenError) return res.status(400).json({ error: tokenError });
  res.status(201).json(await KnowledgeItem.create(data));
}));

r.put('/:id', asyncHandler(async (req, res) => {
  const data = body.parse(req.body);
  const existing = await KnowledgeItem.findById(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  // The price overview is rebuilt from the booking system: only its tags and on/off switch can be changed here.
  if (existing.source === PRICE_SOURCE) {
    delete data.title;
    delete data.content;
  } else {
    const tokenError = await priceTokenError(data.content);
    if (tokenError) return res.status(400).json({ error: tokenError });
  }
  existing.set(data);
  res.json(await existing.save());
}));

r.delete('/:id', asyncHandler(async (req, res) => {
  await KnowledgeItem.findByIdAndDelete(req.params.id);
  res.status(204).end();
}));

export default r;
