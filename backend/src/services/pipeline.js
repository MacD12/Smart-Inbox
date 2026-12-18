import { Contact, Conversation, Message, Setting, AuditLog, Task, TrainingExample } from '../models/index.js';
import { pickExamples } from './training.js';
import { loadAgentKnowledge } from './priceSync.js';
import { offlineAnalyze } from './ai.js';
import { answerMessage } from './localBrain.js';
import { recordGap } from './learning.js';
import { recordAiCall } from './aiCalls.js';
import { buildTrace } from './decision.js';
import { aiLimits } from './budget.js';
import { decide, shouldSendAway, inWhatsAppWindow } from './rules.js';
import { skipReason } from './skip.js';
import { inOrder, onQuiet, quietPeriod, schedule, waitUntil } from './debounce.js';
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
 * Save a message and decide what happens next, without any AI call: skip it, let it wait for the customer's next
 * messages, or answer it now. Returns null for an empty message or one we already have (webhook retries).
 */
export async function receiveInbound(input, { now = new Date(), source = 'inbound' } = {}) {
  if (!input.text?.trim()) return null;
  return inOrder(input.from.email || input.from.phone, async () => {
    if (input.externalId && (await Message.exists({ externalId: input.externalId }))) return null; // dedupe webhook retries

    const [settings, contact] = await Promise.all([Setting.get(), findOrCreateContact(input.from)]);
    const convo = await findOrCreateConversation({ channel: input.channel, contact, subject: input.subject, externalThreadId: input.externalThreadId });
    const previous = await Message.findOne({ conversation: convo._id, status: { $in: ['received', 'sent'] } }).sort({ createdAt: -1, _id: -1 }).lean();
    const skip = skipReason({ text: input.text, channel: input.channel, contact, settings, needsHuman: input.needsHuman, previous });
    const quiet = skip ? 0 : quietPeriod({ channel: input.channel, source, settings });
    const pendingUntil = quiet ? await waitUntil(convo._id, quiet, now) : undefined;

    // Saved together with pendingUntil, so a restart right after this line still finds the message.
    const inbound = await Message.create({
      conversation: convo._id, direction: 'inbound', body: input.text.trim(), externalId: input.externalId,
      rfcMessageId: input.rfcMessageId, rfcReferences: input.rfcReferences, status: 'received', sentBy: 'customer',
      needsHuman: input.needsHuman, pendingUntil,
    });
    if (pendingUntil) schedule(convo._id, pendingUntil);
    await audit('message.received', convo._id, { channel: input.channel });

    Object.assign(convo, { lastMessageAt: now, lastInboundAt: now, unread: true });
    if (pendingUntil && convo.status !== 'awaiting_approval') convo.status = 'open';
    await convo.save();
    return { contact, convo, inbound, skip, pendingUntil };
  });
}

/**
 * Main entry point for every inbound message, whatever the channel.
 * input: { channel, from: { email | phone, name }, text, subject?, externalId?, externalThreadId?, rfcMessageId?,
 *          needsHuman? (reason: never auto-send, e.g. a voice note the AI cannot hear) }
 * source: 'inbound' for a real message, 'test' for the Simulator (see models/AiCall.js)
 */
export async function processInbound(input, options = {}) {
  const received = await receiveInbound(input, options);
  return received && continueInbound(received, options);
}

/** The second half of processInbound, for a message that is already saved. */
export async function continueInbound({ contact, convo, inbound, skip, pendingUntil }, options = {}) {
  if (skip) return finishSkipped({ contact, convo, inbound, skip }, options);
  if (pendingUntil) { // answered by the quiet-period timer
    bus.emit('conversation.updated', { id: convo._id });
    return { conversation: convo, inbound, reply: null, analysis: null, decision: { action: 'wait', reason: 'Waiting for the customer to finish writing.' } };
  }
  return answer({ contact, convo, messages: [inbound] }, options);
}

/** No AI call: tag the message with the free local rules, or close a short "thank you". */
async function finishSkipped({ contact, convo, inbound, skip, answered = [inbound] }, { source = 'inbound' } = {}) {
  let tags;
  if (skip.kind === 'acknowledgement') {
    // The conversation keeps its tags: "thanks" says nothing new about it.
    tags = { category: convo.category, urgency: convo.urgency, sentiment: convo.sentiment, language: contact.language };
    // An older question may still have a draft waiting for a person: that one is not answered yet.
    const draft = await Message.exists({ conversation: convo._id, status: 'draft' });
    convo.status = draft ? 'awaiting_approval' : convo.status === 'closed' ? 'closed' : 'replied';
  } else {
    const { category, urgency, sentiment, language } = offlineAnalyze({ channel: convo.channel, contact, text: inbound.body });
    tags = { category, urgency, sentiment, language };
    Object.assign(convo, { category, urgency, sentiment, status: category === 'spam' ? 'closed' : 'open' });
  }
  await convo.save();
  const decision = { action: 'ignore', reason: skip.reason };
  const skipped = skip.kind === 'acknowledgement' ? skip.kind : contact.blocked ? 'blocked' : 'channel_off';
  await recordAiCall({
    route: 'skipped', conversation: convo._id, message: inbound._id, channel: convo.channel, source, category: tags.category, language: tags.language, decision: decision.action,
    trace: buildTrace({ channel: convo.channel, source, messages: answered, skipped, decision }),
  });
  await audit('message.ignored', convo._id, { reason: skip.reason });
  if (skip.kind === 'off' && !contact.blocked) alertIfNeeded(tags, convo, contact);
  bus.emit('conversation.updated', { id: convo._id });
  return { conversation: convo, inbound, reply: null, analysis: { ...tags, confidence: 1, needs_human: false, reason: skip.reason, reply: '', task_title: null }, decision };
}

function alertIfNeeded({ urgency, sentiment, category }, convo, contact) {
  if (urgency !== 'high' && sentiment !== 'negative') return;
  bus.emit('alert', { conversationId: convo._id, contact: contact.name || contact.email || contact.phone, category });
}

// The customer stopped writing: answer everything they wrote, once.
onQuiet(async (conversationId, messages, { settle, givenUp }) => {
  const convo = await Conversation.findById(conversationId);
  const contact = convo && await Contact.findById(convo.contact);
  if (!contact) { await settle(); return; } // deleted in the meantime
  if (givenUp) {
    await settle();
    convo.status = 'open';
    await convo.save();
    await audit('message.failed', convo._id, { error: 'This message could not be answered automatically: please reply to it yourself.' });
    bus.emit('alert', { conversationId: convo._id, contact: contact.name || contact.phone, category: convo.category });
    bus.emit('conversation.updated', { id: convo._id });
    return;
  }
  const settings = await Setting.get();
  // Blocked or switched off during the quiet period
  const skip = skipReason({ text: '', channel: convo.channel, contact, settings });
  if (skip) {
    await settle();
    await finishSkipped({ contact, convo, inbound: messages.at(-1), skip, answered: messages });
    return;
  }
  await answer({ contact, convo, messages, settle, waited: true });
});

/**
 * Analyse one or more saved messages as one text, then send, draft or ignore the reply.
 * settle: marks the messages as answered. It runs after the reply is saved and before it is sent, so a crash
 * can never send the same reply twice.
 * waited: the messages come out of the WhatsApp quiet period.
 */
async function answer({ contact, convo, messages, settle = async () => {}, waited = false }, { now = new Date(), source = 'inbound' } = {}) {
  const inbound = messages.at(-1);
  const channel = convo.channel;
  const text = messages.map((m) => m.body).join('\n');
  const needsHuman = messages.find((m) => m.needsHuman)?.needsHuman;

  const [settings, { knowledge, examples: allExamples, prices }, history] = await Promise.all([
    Setting.get(),
    loadAgentKnowledge(),
    // Not the messages being answered now, and not what the customer wrote after them: those get their own answer.
    Message.find({
      conversation: convo._id, _id: { $nin: messages.map((m) => m._id) }, status: { $in: ['received', 'sent'] },
      $or: [{ direction: 'outbound' }, { createdAt: { $lte: inbound.createdAt } }],
    }).sort({ createdAt: -1 }).limit(10).lean(),
  ]);

  const examples = pickExamples(text, allExamples, { channel });
  // After a complaint, or with something the AI cannot see, the local brain never answers alone.
  const complained = convo.category === 'complaint' || convo.sentiment === 'negative';
  const analysis = await answerMessage({ channel, contact, history: history.reverse(), text, settings, knowledge, examples, prices, limits: aiLimits }, { unseen: Boolean(needsHuman), complained });
  if (analysis.examplesUsed?.length) {
    await TrainingExample.updateMany({ _id: { $in: analysis.examplesUsed } }, { $inc: { uses: 1 }, $set: { lastUsedAt: now } });
  }
  // Voice notes, images, attachments...: the AI cannot see them, so a person must check before anything is sent.
  if (needsHuman) Object.assign(analysis, { needs_human: true, reason: needsHuman });

  const oneHourAgo = new Date(now.getTime() - 60 * 60 * 1000);
  const recentAutoReplies = await Message.countDocuments({ conversation: convo._id, sentBy: 'ai_auto', createdAt: { $gte: oneHourAgo } });
  const decision = decide({ analysis, settings, channel, contact, recentAutoReplies, now });
  // Before anything is sent or saved: the call is already paid for, so it counts even if a later step fails.
  await recordAiCall({
    ...analysis.call, conversation: convo._id, message: inbound._id, channel, source,
    category: analysis.category, language: analysis.language, confidence: analysis.confidence, decision: decision.action,
    trace: buildTrace({ channel, source, messages, waited, analysis, decision, settings, unseen: Boolean(needsHuman), knowledge, examples }),
  });
  await recordGap({ analysis, conversation: convo._id, message: inbound._id });

  Object.assign(convo, { category: analysis.category, urgency: analysis.urgency, sentiment: analysis.sentiment });
  if (analysis.language && analysis.language !== 'other') { contact.language = analysis.language; await contact.save(); }

  let reply = null;
  const aiMeta = { confidence: analysis.confidence, reason: decision.reason, model: analysis.model, examples: analysis.examplesUsed ?? [], replyTo: inbound._id };

  if (decision.action === 'auto_send') {
    reply = await Message.create({ conversation: convo._id, direction: 'outbound', body: analysis.reply, status: 'draft', sentBy: 'ai_auto', ai: aiMeta });
    await settle();
    await deliver(reply, convo, contact);
    convo.status = reply.status === 'sent' ? 'replied' : 'awaiting_approval';
    await audit('reply.auto_sent', convo._id, { messageId: reply._id, status: reply.status });
  } else if (decision.action === 'draft') {
    reply = await Message.create({ conversation: convo._id, direction: 'outbound', body: analysis.reply || '', status: 'draft', sentBy: 'ai_approved', ai: aiMeta }).catch(() => null);
    await settle();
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
    await settle();
    convo.status = analysis.category === 'spam' ? 'closed' : 'open';
    await audit('message.ignored', convo._id, { reason: decision.reason });
  }
  await convo.save();

  if (analysis.task_title) {
    await Task.create({ title: analysis.task_title, conversation: convo._id, contact: contact._id, priority: analysis.urgency });
    await audit('task.created', convo._id, { title: analysis.task_title });
  }
  alertIfNeeded(analysis, convo, contact);
  bus.emit('conversation.updated', { id: convo._id });

  return { conversation: convo, inbound, reply, analysis, decision };
}
