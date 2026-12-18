import { Router } from 'express';
import { z } from 'zod';
import { processInbound } from '../services/pipeline.js';
import { asyncHandler } from '../middleware/auth.js';

/** Demo/testing: inject an inbound message as if it came from Gmail or WhatsApp. */
const r = Router();
const body = z.object({
  channel: z.enum(['email', 'whatsapp']),
  name: z.string().max(100).optional(),
  email: z.string().email().optional(),
  phone: z.string().regex(/^\d{8,15}$/).optional(),
  subject: z.string().max(200).optional(),
  text: z.string().trim().min(1).max(5000),
}).refine((b) => (b.channel === 'email' ? !!b.email : !!b.phone), { message: 'email is required for email, phone (digits only) for whatsapp' });

r.post('/', asyncHandler(async (req, res) => {
  const b = body.parse(req.body);
  const result = await processInbound({
    channel: b.channel,
    from: b.channel === 'email' ? { email: b.email.toLowerCase(), name: b.name } : { phone: b.phone, name: b.name },
    subject: b.subject,
    text: b.text,
  }, { source: 'test' });
  res.status(201).json({
    conversationId: result.conversation._id,
    messageId: result.inbound._id, // opens "How it decided"
    analysis: result.analysis,
    decision: result.decision,
    reply: result.reply,
  });
}));

export default r;
