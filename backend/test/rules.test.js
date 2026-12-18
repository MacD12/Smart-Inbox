import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide, isWithinBusinessHours, inWhatsAppWindow, shouldSendAway } from '../src/services/rules.js';

const settings = {
  killSwitch: false,
  channelModes: { email: 'auto', whatsapp: 'auto' },
  autoSendCategories: ['faq'],
  confidenceThreshold: 0.85,
  maxAutoRepliesPerContactPerHour: 3,
  businessHours: { timezone: 'Asia/Colombo', start: '09:00', end: '18:00', days: [1, 2, 3, 4, 5] },
};
const faq = { category: 'faq', confidence: 0.95, needs_human: false, sentiment: 'neutral', reply: 'We open at 9.' };

test('safe FAQ with high confidence is auto-sent', () => {
  assert.equal(decide({ analysis: faq, settings, channel: 'whatsapp' }).action, 'auto_send');
});

test('kill switch forces draft', () => {
  assert.equal(decide({ analysis: faq, settings: { ...settings, killSwitch: true }, channel: 'email' }).action, 'draft');
});

test('low confidence forces draft', () => {
  const d = decide({ analysis: { ...faq, confidence: 0.6 }, settings, channel: 'email' });
  assert.equal(d.action, 'draft');
  assert.match(d.reason, /below/);
});

test('complaints are never auto-sent, even if listed', () => {
  const s = { ...settings, autoSendCategories: ['faq', 'complaint'] };
  assert.equal(decide({ analysis: { ...faq, category: 'complaint' }, settings: s, channel: 'email' }).action, 'draft');
});

test('draft mode channel never auto-sends', () => {
  const s = { ...settings, channelModes: { email: 'draft', whatsapp: 'auto' } };
  assert.equal(decide({ analysis: faq, settings: s, channel: 'email' }).action, 'draft');
});

test('off mode and spam are ignored', () => {
  const s = { ...settings, channelModes: { email: 'off', whatsapp: 'auto' } };
  assert.equal(decide({ analysis: faq, settings: s, channel: 'email' }).action, 'ignore');
  assert.equal(decide({ analysis: { ...faq, category: 'spam' }, settings, channel: 'whatsapp' }).action, 'ignore');
});

test('VIP and blocked contacts', () => {
  assert.equal(decide({ analysis: faq, settings, channel: 'email', contact: { vip: true } }).action, 'draft');
  assert.equal(decide({ analysis: faq, settings, channel: 'email', contact: { blocked: true } }).action, 'ignore');
});

test('rate limit protects against reply loops', () => {
  assert.equal(decide({ analysis: faq, settings, channel: 'whatsapp', recentAutoReplies: 3 }).action, 'draft');
});

test('business hours in Asia/Colombo', () => {
  // 2026-12-15 is a Tuesday. 05:00 UTC = 10:30 Colombo (open); 14:00 UTC = 19:30 (closed)
  assert.equal(isWithinBusinessHours(new Date('2026-12-15T05:00:00Z'), settings.businessHours), true);
  assert.equal(isWithinBusinessHours(new Date('2026-12-15T14:00:00Z'), settings.businessHours), false);
  // Sunday
  assert.equal(isWithinBusinessHours(new Date('2026-12-13T05:00:00Z'), settings.businessHours), false);
});

test('away message only outside hours and only for drafts', () => {
  const night = new Date('2026-12-15T16:00:00Z');
  assert.equal(shouldSendAway({ settings, decision: { action: 'draft' }, now: night }), true);
  assert.equal(shouldSendAway({ settings, decision: { action: 'auto_send' }, now: night }), false);
  assert.equal(shouldSendAway({ settings, decision: { action: 'draft' }, now: night, alreadySentAwayRecently: true }), false);
  assert.equal(shouldSendAway({ settings: { ...settings, awayEnabled: false }, decision: { action: 'draft' }, now: night }), false, 'away message switched off');
});

test('WhatsApp 24-hour window', () => {
  const now = new Date('2026-12-15T12:00:00Z');
  assert.equal(inWhatsAppWindow(new Date('2026-12-15T00:00:00Z'), now), true);
  assert.equal(inWhatsAppWindow(new Date('2026-12-14T11:00:00Z'), now), false);
  assert.equal(inWhatsAppWindow(null, now), false);
});
