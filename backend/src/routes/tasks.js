import { Router } from 'express';
import { z } from 'zod';
import { Task } from '../models/index.js';
import { asyncHandler } from '../middleware/auth.js';

const r = Router();
r.get('/', asyncHandler(async (_req, res) => res.json(await Task.find().populate('contact', 'name email phone').sort({ createdAt: -1 }).limit(100))));
r.patch('/:id', asyncHandler(async (req, res) => {
  const update = z.object({ status: z.enum(['todo', 'in_progress', 'done']).optional(), assignee: z.string().max(100).optional() }).parse(req.body);
  const t = await Task.findByIdAndUpdate(req.params.id, update, { returnDocument: 'after' });
  if (!t) return res.status(404).json({ error: 'Not found' });
  res.json(t);
}));
export default r;
