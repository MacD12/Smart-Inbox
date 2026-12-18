import { test } from 'node:test';
import assert from 'node:assert/strict';
import { similarity, pickExamples, outcomeOf, computePerformance, suggest, reasonCode } from '../src/services/training.js';
import { offlineAnalyze } from '../src/services/ai.js';

test('similarity and example picking (English, Sinhala)', () => {
  assert.equal(similarity('Do you deliver to Kandy?', 'Do you deliver to Kandy?'), 1);
  assert.equal(similarity('hello', ''), 0);
  assert.ok(similarity('Do you deliver to Kandy?', 'Can you deliver to Kandy this week?') > 0.5);
  assert.ok(similarity('ඔබ කැන්ඩි වලට බෙදාහරිනවාද', 'ඔබ කැන්ඩි වලට බෙදාහරිනවාද?') > 0.9);
  const examples = [
    { _id: 'a', customerMessage: 'Do you deliver to Kandy?', idealReply: 'Yes, 2 days.', channel: 'any' },
    { _id: 'b', customerMessage: 'What is your bank account number?', idealReply: 'BOC 123', channel: 'email' },
    { _id: 'c', customerMessage: 'Do you deliver to Kandy?', idealReply: 'off', active: false },
  ];
  const picked = pickExamples('do you deliver to kandy', examples, { channel: 'whatsapp' });
  assert.deepEqual(picked.map((p) => p.example._id), ['a']); // inactive and other-channel examples are left out
});

test('offline brain reuses a very similar training example', () => {
  const example = { _id: 'x1', customerMessage: 'Do you deliver to Kandy?', idealReply: 'Yes! Kandy delivery takes 2 days and costs Rs. 450.', category: 'faq' };
  const a = offlineAnalyze({ channel: 'whatsapp', contact: {}, text: 'Do you deliver to Kandy?', examples: [{ example, score: 1 }] });
  assert.equal(a.reply, example.idealReply);
  assert.equal(a.category, 'faq');
  assert.ok(a.confidence >= 0.9);
  assert.deepEqual(a.examplesUsed, ['x1']);
  const weak = offlineAnalyze({ channel: 'whatsapp', contact: {}, text: 'Do you deliver to Kandy?', examples: [{ example, score: 0.3 }] });
  assert.notEqual(weak.reply, example.idealReply);
  const complaint = offlineAnalyze({ channel: 'whatsapp', contact: {}, text: 'Terrible service, I want a refund', examples: [{ example, score: 1 }] });
  assert.equal(complaint.category, 'complaint'); // complaints never take a learned shortcut
});

test('outcome of each reply', () => {
  assert.equal(outcomeOf({ sentBy: 'ai_auto', status: 'sent' }), 'auto');
  assert.equal(outcomeOf({ sentBy: 'ai_auto', status: 'sent', ai: { reason: 'Outside business hours: away message.' } }), 'away');
  assert.equal(outcomeOf({ sentBy: 'ai_approved', status: 'sent' }), 'approved');
  assert.equal(outcomeOf({ sentBy: 'ai_approved', status: 'failed' }), 'approved');
  assert.equal(outcomeOf({ sentBy: 'human', status: 'sent', ai: { originalDraft: 'x' } }), 'edited');
  assert.equal(outcomeOf({ sentBy: 'human', status: 'sent' }), 'manual');
  assert.equal(outcomeOf({ sentBy: 'ai_approved', status: 'rejected' }), 'rejected');
  assert.equal(outcomeOf({ sentBy: 'ai_approved', status: 'draft' }), 'pending');
});

test('performance numbers, calibration and daily trend', () => {
  const now = new Date('2026-12-17T10:00:00Z');
  const at = (d) => new Date(now.getTime() - d * 864e5);
  const m = (sentBy, status, conf, extra = {}) => ({ conversation: 'c1', sentBy, status, ai: { confidence: conf, reason: 'x', ...extra.ai }, createdAt: extra.at ?? at(0), learnStatus: extra.learnStatus });
  const messages = [
    m('ai_auto', 'sent', 0.95),
    m('ai_approved', 'sent', 0.9),
    m('ai_approved', 'sent', 0.75, { at: at(1) }),
    m('human', 'sent', 0.6, { ai: { originalDraft: 'old' } }),
    m('ai_approved', 'rejected', 0.4),
    m('ai_approved', 'rejected', 0.4, { learnStatus: 'dismissed' }),
    m('human', 'sent', undefined),
    m('ai_approved', 'draft', 0.8),
  ];
  const p = computePerformance({ messages, convoInfo: new Map([['c1', { channel: 'whatsapp', category: 'faq', language: 'si' }]]), inboundCount: 9, days: 7, now, settings: { confidenceThreshold: 0.85, autoSendCategories: ['faq'] } });
  assert.equal(p.totals.auto, 1);
  assert.equal(p.totals.approved, 2);
  assert.equal(p.totals.edited, 1);
  assert.equal(p.totals.rejected, 2);
  assert.equal(p.totals.manual, 1);
  assert.equal(p.totals.pending, 1);
  assert.equal(p.totals.reviewed, 5);
  assert.equal(p.totals.acceptedRate, 0.4);
  assert.equal(p.totals.autoRate, 0.2); // 1 of 5 sent replies (auto + approved + edited + manual)
  assert.equal(p.training.toReview, 2); // the dismissed rejection is not counted
  assert.equal(p.daily.length, 7);
  assert.equal(p.daily.at(-1).date, '2026-12-17');
  assert.equal(p.daily.at(-1).approved, 1);
  assert.equal(p.daily.at(-2).approved, 1);
  const b = Object.fromEntries(p.calibration.map((x) => [x.key, x]));
  assert.equal(b['0-50'].reviewed, 2);
  assert.equal(b['0-50'].acceptedRate, 0);
  assert.equal(b['85-95'].acceptedRate, 1);
  assert.equal(b['85-95'].containsThreshold, true);
  assert.equal(p.byLanguage[0].key, 'si');
  assert.equal(p.byChannel[0].key, 'whatsapp');
});

test('suggestions', () => {
  const summary = { reviewed: 30, acceptedRate: 0.93 };
  const categories = [
    { key: 'lead', reviewed: 12, acceptedRate: 0.92, edited: 1, rejected: 0 },
    { key: 'support', reviewed: 10, acceptedRate: 0.4, edited: 4, rejected: 2 },
  ];
  const calibration = [{ key: '70-85', min: 0.7, reviewed: 12, approved: 11, acceptedRate: 0.92 }, { key: '85-95', min: 0.85, reviewed: 5, approved: 5 }];
  const codes = suggest({ summary, categories, calibration, threshold: 0.85, settings: { autoSendCategories: ['faq'], channelModes: { email: 'draft', whatsapp: 'draft' } }, demoAI: true, toReview: 3, knowledgeCount: 2 }).map((s) => s.code + (s.category ? `:${s.category}` : ''));
  assert.deepEqual(codes, ['offlineBrain', 'fewKnowledge', 'reviewEdits', 'enableAuto:lead', 'weakCategory:support', 'lowerThreshold', 'readyForAuto']);
});

test('decision reasons group into translatable codes', async () => {
  const { decide } = await import('../src/services/rules.js');
  const settings = { channelModes: { email: 'auto' }, autoSendCategories: ['faq'], confidenceThreshold: 0.85, maxAutoRepliesPerContactPerHour: 3 };
  const reason = (analysis) => decide({ analysis: { reply: 'Hi', sentiment: 'neutral', ...analysis }, settings, channel: 'email' }).reason;
  assert.deepEqual(reasonCode(reason({ category: 'faq', confidence: 0.6 })), { code: 'lowConfidence', detail: null });
  assert.deepEqual(reasonCode(reason({ category: 'payment', confidence: 0.9 })), { code: 'neverAuto', detail: 'payment' });
  assert.deepEqual(reasonCode(reason({ category: 'lead', confidence: 0.9 })), { code: 'notInList', detail: 'lead' });
  assert.equal(reasonCode('Channel is in Draft and approve mode. (simulated: channel not connected)').code, 'draftMode');
  assert.deepEqual(reasonCode('Voice note: please listen.'), { code: 'ai', detail: 'Voice note: please listen.' });

  const msg = (reason, status = 'sent') => ({ createdAt: new Date(), status, sentBy: 'ai_approved', ai: { confidence: 0.7, reason }, conversation: 'c' });
  const p = computePerformance({ messages: [msg('"payment" messages are never auto-sent.'), msg('"complaint" messages are never auto-sent.'), msg('"payment" messages are never auto-sent.')], days: 7 });
  assert.deepEqual(p.reasons, [{ code: 'neverAuto', n: 3, details: ['payment', 'complaint'] }]);
});
