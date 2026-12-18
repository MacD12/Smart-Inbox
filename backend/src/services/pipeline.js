import { Contact, Conversation, Message, Setting, AuditLog, Task, TrainingExample } from '../models/index.js';
import { pickExamples } from './training.js';
import { loadAgentKnowledge } from './priceSync.js';
import { analyzeMessage } from './ai.js';
import { recordAiCall } from './aiCalls.js';
import { decide, shouldSendAway, inWhatsAppWindow } from './rules.js';
import { sendWhatsAppText } from '../channels/whatsapp.js';
import { sendEmail } from '../channels/email.js';
import { bus } from './events.js';

const audit = (action, conversation, details, actor = 'system') =>
  AuditLog.create({ action, conversation, details, actor });

async function findOrCreateContact({ email, phone, name }) {
  const query = email ? { email } : { phone };
  let contact = await Contact.findOne(query);
  if (!contact) contact = await Contact.create({ ...query, name });
  else if (name && !contact.name) { contact.name = name; await contact.save(); }
  return contact;
}

async function findOrCreateConversation({ channel, contact, subject, externalThreadId }) {
  let convo = externalThreadId ? await Conversation.findOne({ channel, externalThreadId }) : null;
  convo ??= await Conversation.findOne({ channel, contact: contact._id, status: { $ne: 'closed' } }).sort({ lastMessageAt: -1 });
  convo ??= await Conversation.create({ channel, contact: contact._id, subject, externalThreadId });
  return convo;
}

/** Deliver an outbound message through the right channel and record the result. */
export async function deliver(message, convo, contact) {
  try {
    let result;
    if (convo.channel === 'whatsapp') {
      if (!inWhatsAppWindow(convo.lastInboundAt)) {
        throw new Error('More than 24 hours since the customer\'s last WhatsApp message: WhatsApp only allows an approved template now. Use "Send template" to restart the chat.');
      }
      result = await sendWhatsAppText(contact.phone, message.body);
    } else {
      const lastInbound = await Message.findOne({ conversation: convo._id, direction: 'inbound' }).sort({ createdAt: -1 });
      result = await sendEmail({
        to: contact.email, subject: convo.subject, body: message.body, threadId: convo.externalThreadId, language: contact.language,
        inReplyTo: lastInbound?.rfcMessageId, references: lastInbound?.rfcReferences,
      });
    }
    message.status = 'sent';
    message.externalId = result.id;
    if (result.simulated) message.set('ai.reason', `${message.ai?.reason ?? ''} (simulated: channel not connected)`.trim());
  } catch (err) {
    message.status = 'failed';
    message.error = err.message;
  }
  await message.save();
  return message;
}

const DELIVERY_RANK = { sent: 1, delivered: 2, read: 3, failed: 4 };

/** WhatsApp status webhook: sent -> delivered -> read, or failed (with Meta's reason). */
export async function applyDeliveryStatus({ externalId, status, error }) {
  const msg = await Message.findOne({ externalId, direction: 'outbound' });
  if (!msg || (DELIVERY_RANK[status] ?? 0) <= (DELIVERY_RANK[msg.delivery] ?? 0)) return null; // unknown or out of order
  msg.delivery = status;
  if (status === 'failed') {
    msg.status = 'failed';
    msg.error = error || 'WhatsApp could not deliver this message.';
    await Conversation.updateOne({ _id: msg.conversation }, { status: 'open' });
    await audit('message.failed', msg.conversation, { messageId: msg._id, error: msg.error });
  }
  await msg.save();
  bus.emit('conversation.updated', { id: msg.conversation });
  return msg;
}

/**
 * Main entry point for every inbound message, whatever the channel.
 * input: { channel, from: { email | phone, name }, text, subject?, externalId?, externalThreadId?, rfcMessageId?,
 *          needsHuman? (reason: never auto-send, e.g. a voice note the AI cannot hear) }
 * source: 'inbound' for a real message, 'test' for the Simulator (see models/AiCall.js)
 */
export async function processInbound(input, { now = new Date(), source = 'inbound' } = {}) {
  if (!input.text?.trim()) return null;
  if (input.externalId && (await Message.exists({ externalId: input.externalId }))) return null; // dedupe webhook retries

  const contact = await findOrCreateContact(input.from);
  const convo = await findOrCreateConversation({ channel: input.channel, contact, subject: input.subject, externalThreadId: input.externalThreadId });

  const inbound = await Message.create({
    conversation: convo._id, direction: 'inbound', body: input.text.trim(), externalId: input.externalId,
    rfcMessageId: input.rfcMessageId, rfcReferences: input.rfcReferences, status: 'received', sentBy: 'customer',
  });
  await audit('message.received', convo._id, { channel: input.channel });

  const [settings, { knowledge, examples: allExamples, prices }, history] = await Promise.all([
    Setting.get(),
    loadAgentKnowledge(),
    Message.find({ conversation: convo._id, _id: { $ne: inbound._id }, status: { $in: ['received', 'sent'] } }).sort({ createdAt: -1 }).limit(10).lean(),
  ]);

  const examples = pickExamples(input.text, allExamples, { channel: input.channel });
  const analysis = await analyzeMessage({ channel: input.channel, contact, history: history.reverse(), text: input.text, settings, knowledge, examples, prices });
  if (analysis.examplesUsed?.length) {
    await TrainingExample.updateMany({ _id: { $in: analysis.examplesUsed } }, { $inc: { uses: 1 }, $set: { lastUsedAt: now } });
  }
  // Voice notes, images, attachments...: the AI cannot see them, so a person must check before anything is sent.
  if (input.needsHuman) Object.assign(analysis, { needs_human: true, reason: input.needsHuman });

  const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
  const recentAutoReplies = await Message.countDocuments({ conversation: convo._id, sentBy: 'ai_auto', createdAt: { $gte: oneHourAgo } });
  const decision = decide({ analysis, settings, channel: input.channel, contact, recentAutoReplies, now });
  // Before anything is sent or saved: the call is already paid for, so it counts even if a later step fails.
  await recordAiCall({
    ...analysis.call, conversation: convo._id, message: inbound._id, channel: input.channel, source,
    category: analysis.category, language: analysis.language, confidence: analysis.confidence, decision: decision.action,
  });

  Object.assign(convo, {
    category: analysis.category, urgency: analysis.urgency, sentiment: analysis.sentiment,
    lastMessageAt: now, lastInboundAt: now, unread: true,
  });
  if (analysis.language && analysis.language !== 'other') { contact.language = analysis.language; await contact.save(); }

  let reply = null;
  const aiMeta = { confidence: analysis.confidence, reason: decision.reason, model: analysis.model, examples: analysis.examplesUsed ?? [] };

  if (decision.action === 'auto_send') {
    reply = await Message.create({ conversation: convo._id, direction: 'outbound', body: analysis.reply, status: 'draft', sentBy: 'ai_auto', ai: aiMeta });
    await deliver(reply, convo, contact);
    convo.status = reply.status === 'sent' ? 'replied' : 'awaiting_approval';
    await audit('reply.auto_sent', convo._id, { messageId: reply._id, status: reply.status });
  } else if (decision.action === 'draft') {
    reply = await Message.create({ conversation: convo._id, direction: 'outbound', body: analysis.reply || '', status: 'draft', sentBy: 'ai_approved', ai: aiMeta }).catch(() => null);
    convo.status = 'awaiting_approval';
    await audit('reply.drafted', convo._id, { reason: decision.reason });

    const recentAway = await Message.exists({ conversation: convo._id, sentBy: 'ai_auto', 'ai.reason': /away message/, createdAt: { $gte: new Date(now.getTime() - 12 * 3600e3) } });
    if (shouldSendAway({ settings, decision, now, alreadySentAwayRecently: !!recentAway })) {
      const awayBody = settings.awayMessages?.[contact.language]?.trim() || settings.awayMessage;
      const away = await Message.create({ conversation: convo._id, direction: 'outbound', body: awayBody, status: 'draft', sentBy: 'ai_auto', ai: { confidence: 1, reason: 'Outside business hours: away message.' } });
      await deliver(away, convo, contact);
      await audit('reply.away_sent', convo._id, {});
    }
  } else {
    convo.status = analysis.category === 'spam' ? 'closed' : 'open';
    await audit('message.ignored', convo._id, { reason: decision.reason });
  }
  await convo.save();

  if (analysis.task_title) {
    await Task.create({ title: analysis.task_title, conversation: convo._id, contact: contact._id, priority: analysis.urgency });
    await audit('task.created', convo._id, { title: analysis.task_title });
  }
  if (analysis.urgency === 'high' || analysis.sentiment === 'negative') {
    bus.emit('alert', { conversationId: convo._id, contact: contact.name || contact.email || contact.phone, category: analysis.category });
  }
  bus.emit('conversation.updated', { id: convo._id });

  return { conversation: convo, inbound, reply, analysis, decision };
}
