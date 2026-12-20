import { Router } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import { Conversation, Message, Contact, AuditLog } from '../models/index.js';
import { deliver } from '../services/pipeline.js';
import { inWhatsAppWindow } from '../services/rules.js';
import { sendWhatsAppTemplate } from '../channels/whatsapp.js';
import { previewEmail } from '../channels/email.js';
import { config } from '../config.js';
import { asyncHandler } from '../middleware/auth.js';
import { bus } from '../services/events.js';

const r = Router();
const oid = (id) => mongoose.isValidObjectId(id);

// GET /api/conversations?status=&channel=&category=&q=&page=
r.get('/', asyncHandler(async (req, res) => {
  const { status, channel, category, q } = req.query;
  const page = Math.max(1, Number(req.query.page) || 1);
  const filter = {};
  if (status) filter.status = status;
  if (channel) filter.channel = channel;
  if (category) filter.category = category;
  if (q) {
    const rx = new RegExp(String(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    const contacts = await Contact.find({ $or: [{ name: rx }, { email: rx }, { phone: rx }, { company: rx }] }).select('_id');
    filter.$or = [{ subject: rx }, { contact: { $in: contacts.map((c) => c._id) } }];
  }
  const [items, total] = await Promise.all([
    Conversation.find(filter).populate('contact').sort({ lastMessageAt: -1 }).skip((page - 1) * 30).limit(30).lean(),
    Conversation.countDocuments(filter),
  ]);
  const lastMessages = await Message.aggregate([
    { $match: { conversation: { $in: items.map((i) => i._id) }, direction: 'inbound' } },
    { $sort: { createdAt: -1 } },
    { $group: { _id: '$conversation', body: { $first: '$body' } } },
  ]);
  const preview = Object.fromEntries(lastMessages.map((m) => [String(m._id), m.body]));
  res.json({ items: items.map((i) => ({ ...i, preview: preview[String(i._id)] || '' })), total, page });
}));

r.get('/:id', asyncHandler(async (req, res) => {
  if (!oid(req.params.id)) return res.status(400).json({ error: 'Bad id' });
  const convo = await Conversation.findById(req.params.id).populate('contact');
  if (!convo) return res.status(404).json({ error: 'Not found' });
  if (convo.unread) { convo.unread = false; await convo.save(); }
  const messages = await Message.find({ conversation: convo._id }).sort({ createdAt: 1 }).lean();
  const whatsapp = convo.channel === 'whatsapp'
    ? { windowOpen: inWhatsAppWindow(convo.lastInboundAt), template: config.whatsapp.templateName || null }
    : undefined;
  res.json({ conversation: convo, messages, whatsapp });
}));

// Approve (optionally edited) draft -> send
const approveBody = z.object({ body: z.string().trim().min(1).max(4000).optional() });
r.post('/:id/messages/:messageId/approve', asyncHandler(async (req, res) => {
  const { body } = approveBody.parse(req.body ?? {});
  const msg = await Message.findOne({ _id: req.params.messageId, conversation: req.params.id, status: 'draft' });
  if (!msg) return res.status(404).json({ error: 'Draft not found' });
  const convo = await Conversation.findById(req.params.id);
  const contact = await Contact.findById(convo.contact);
  if (body && body !== msg.body) { msg.set('ai.originalDraft', msg.body); msg.body = body; msg.sentBy = 'human'; }
  await deliver(msg, convo, contact);
  convo.status = msg.status === 'sent' ? 'replied' : convo.status;
  convo.lastMessageAt = new Date();
  await convo.save();
  await AuditLog.create({ action: 'draft.approved', actor: 'admin', conversation: convo._id, details: { edited: !!msg.ai?.originalDraft, status: msg.status } });
  bus.emit('conversation.updated', { id: convo._id });
  res.json(msg);
}));

r.post('/:id/messages/:messageId/reject', asyncHandler(async (req, res) => {
  const msg = await Message.findOneAndUpdate({ _id: req.params.messageId, conversation: req.params.id, status: 'draft' }, { status: 'rejected' }, { returnDocument: 'after' });
  if (!msg) return res.status(404).json({ error: 'Draft not found' });
  await Conversation.updateOne({ _id: req.params.id }, { status: 'open' });
  await AuditLog.create({ action: 'draft.rejected', actor: 'admin', conversation: req.params.id });
  res.json(msg);
}));

// Manual reply written by a person
const replyBody = z.object({ body: z.string().trim().min(1).max(4000) });
r.post('/:id/reply', asyncHandler(async (req, res) => {
  const { body } = replyBody.parse(req.body);
  const convo = await Conversation.findById(req.params.id);
  if (!convo) return res.status(404).json({ error: 'Not found' });
  const contact = await Contact.findById(convo.contact);
  const msg = await Message.create({ conversation: convo._id, direction: 'outbound', body, status: 'draft', sentBy: 'human' });
  await deliver(msg, convo, contact);
  // Any other pending drafts are superseded
  await Message.updateMany({ conversation: convo._id, status: 'draft' }, { status: 'rejected' });
  convo.status = msg.status === 'sent' ? 'replied' : convo.status;
  convo.lastMessageAt = new Date();
  await convo.save();
  await AuditLog.create({ action: 'reply.manual', actor: 'admin', conversation: convo._id, details: { status: msg.status } });
  bus.emit('conversation.updated', { id: convo._id });
  res.status(201).json(msg);
}));

// Email only: how a reply looks for the customer (logo, colours, price cards, signature). Nothing is sent or saved.
const previewBody = z.object({ body: z.string().trim().min(1).max(20_000) });
r.post('/:id/email-preview', asyncHandler(async (req, res) => {
  const { body } = previewBody.parse(req.body);
  const convo = await Conversation.findById(req.params.id).populate('contact');
  if (!convo) return res.status(404).json({ error: 'Not found' });
  if (convo.channel !== 'email') return res.status(400).json({ error: 'The email preview is only for email conversations.' });
  res.json(await previewEmail({ to: convo.contact.email, subject: convo.subject, body, language: convo.contact.language }));
}));

// WhatsApp only: send the approved template to restart a chat after the 24-hour window has closed.
r.post('/:id/whatsapp-template', asyncHandler(async (req, res) => {
  const convo = await Conversation.findById(req.params.id);
  if (!convo) return res.status(404).json({ error: 'Not found' });
  if (convo.channel !== 'whatsapp') return res.status(400).json({ error: 'Templates are only for WhatsApp conversations.' });
  if (!config.whatsapp.templateName) return res.status(400).json({ error: 'No template set: put an approved template name in WHATSAPP_TEMPLATE_NAME in backend/.env and restart.' });
  const contact = await Contact.findById(convo.contact);
  const msg = await Message.create({ conversation: convo._id, direction: 'outbound', body: `[Template: ${config.whatsapp.templateName}]`, status: 'draft', sentBy: 'human' });
  try {
    const result = await sendWhatsAppTemplate(contact.phone);
    Object.assign(msg, { status: 'sent', externalId: result.id });
    if (result.simulated) msg.set('ai.reason', '(simulated: channel not connected)');
  } catch (err) {
    Object.assign(msg, { status: 'failed', error: err.message });
  }
  await msg.save();
  convo.lastMessageAt = new Date();
  await convo.save();
  await AuditLog.create({ action: 'whatsapp.template_sent', actor: 'admin', conversation: convo._id, details: { template: config.whatsapp.templateName, status: msg.status } });
  bus.emit('conversation.updated', { id: convo._id });
  res.status(201).json(msg);
}));

const patchBody = z.object({
  status: z.enum(['open', 'awaiting_approval', 'replied', 'closed']).optional(),
  assignee: z.string().max(100).optional(),
  category: z.string().optional(),
});
r.patch('/:id', asyncHandler(async (req, res) => {
  const convo = await Conversation.findByIdAndUpdate(req.params.id, patchBody.parse(req.body), { returnDocument: 'after', runValidators: true });
  if (!convo) return res.status(404).json({ error: 'Not found' });
  res.json(convo);
}));

export default r;
