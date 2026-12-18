import { Router } from 'express';
import { Conversation, Message, Task, AuditLog } from '../models/index.js';
import { asyncHandler } from '../middleware/auth.js';

const r = Router();

r.get('/', asyncHandler(async (_req, res) => {
  const since = new Date(Date.now() - 7 * 24 * 3600e3);
  const [byStatus, byCategory, byChannel, sentBy, awaiting, openTasks, recent] = await Promise.all([
    Conversation.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    Conversation.aggregate([{ $match: { updatedAt: { $gte: since } } }, { $group: { _id: '$category', n: { $sum: 1 } } }, { $sort: { n: -1 } }]),
    Conversation.aggregate([{ $group: { _id: '$channel', n: { $sum: 1 } } }]),
    Message.aggregate([{ $match: { direction: 'outbound', status: 'sent', createdAt: { $gte: since } } }, { $group: { _id: '$sentBy', n: { $sum: 1 } } }]),
    Conversation.countDocuments({ status: 'awaiting_approval' }),
    Task.countDocuments({ status: { $ne: 'done' } }),
    AuditLog.find().sort({ createdAt: -1 }).limit(15).lean(),
  ]);

  // Average first-response time over the last 7 days (inbound -> first outbound sent)
  const pairs = await Message.aggregate([
    { $match: { createdAt: { $gte: since } } },
    { $sort: { createdAt: 1 } },
    { $group: {
      _id: '$conversation',
      firstIn: { $min: { $cond: [{ $eq: ['$direction', 'inbound'] }, '$createdAt', null] } },
      firstOut: { $min: { $cond: [{ $and: [{ $eq: ['$direction', 'outbound'] }, { $eq: ['$status', 'sent'] }] }, '$createdAt', null] } },
    } },
    { $match: { firstIn: { $ne: null }, firstOut: { $ne: null } } },
    { $project: { ms: { $subtract: ['$firstOut', '$firstIn'] } } },
    { $match: { ms: { $gte: 0 } } },
    { $group: { _id: null, avg: { $avg: '$ms' } } },
  ]);

  const toMap = (arr) => Object.fromEntries(arr.map((x) => [x._id, x.n]));
  res.json({
    byStatus: toMap(byStatus), byCategory, byChannel: toMap(byChannel), sentBy: toMap(sentBy),
    awaitingApproval: awaiting, openTasks,
    avgFirstResponseMinutes: pairs[0] ? Math.round(pairs[0].avg / 60000) : null,
    recentActivity: recent,
  });
}));

export default r;
