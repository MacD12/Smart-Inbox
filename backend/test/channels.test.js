import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseWebhook, parseStatuses, explainWhatsAppError, verifySignature } from '../src/channels/whatsapp.js';
import { parseGmailMessage, autoMailReason, stripQuoted, buildReplyMime, encodeHeader, htmlToText } from '../src/channels/gmail.js';

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64url');
const wa = (messages, extra = {}) => ({ entry: [{ changes: [{ field: 'messages', value: { contacts: [{ wa_id: '94771234567', profile: { name: 'Nimal' } }], messages, ...extra } }] }] });

test('WhatsApp: reactions and system messages never trigger a reply', () => {
  const msgs = parseWebhook(wa([
    { from: '94771234567', id: 'w1', type: 'reaction', reaction: { emoji: '👍', message_id: 'x' } },
    { from: '94771234567', id: 'w2', type: 'unsupported' },
    { from: '94771234567', id: 'w3', type: 'text', text: { body: 'Hi' } },
  ]));
  assert.deepEqual(msgs.map((m) => m.externalId), ['w3']);
  assert.equal(msgs[0].needsHuman, undefined);
});

test('WhatsApp: image captions are kept and media goes to a person', () => {
  const [img, loc] = parseWebhook(wa([
    { from: '94771234567', id: 'w4', type: 'image', image: { caption: 'Is this in stock?' } },
    { from: '94771234567', id: 'w5', type: 'location', location: { latitude: 6.9, longitude: 79.8, name: 'Office' } },
  ]));
  assert.match(img.text, /^Is this in stock\?/);
  assert.match(img.text, /\[image attached\]/);
  assert.ok(img.needsHuman);
  assert.equal(loc.text, '[location] Office (6.9, 79.8)');
});

test('WhatsApp: delivery statuses are parsed with readable errors', () => {
  const payload = { entry: [{ changes: [{ value: { statuses: [
    { id: 'm1', status: 'delivered' },
    { id: 'm2', status: 'failed', errors: [{ code: 131047, title: 'Re-engagement message' }] },
    { id: 'm3', status: 'deleted' },
  ] } }] }] };
  const s = parseStatuses(payload);
  assert.equal(s.length, 2);
  assert.equal(s[0].status, 'delivered');
  assert.match(s[1].error, /24 hours/);
  assert.match(explainWhatsAppError({ code: 190, message: 'expired' }), /System User token/);
  assert.match(explainWhatsAppError({ code: 999, message: 'Odd' }), /Odd \(code 999\)/);
});

test('WhatsApp: signature check rejects a missing body when a secret is set', async () => {
  const { config } = await import('../src/config.js');
  const before = config.whatsapp.appSecret;
  config.whatsapp.appSecret = 'secret';
  try {
    const body = Buffer.from('{"a":1}');
    const crypto = await import('node:crypto');
    const sig = `sha256=${crypto.createHmac('sha256', 'secret').update(body).digest('hex')}`;
    assert.equal(verifySignature(body, sig), true);
    assert.equal(verifySignature(body, 'sha256=00'), false);
    assert.equal(verifySignature({}, sig), false);
  } finally {
    config.whatsapp.appSecret = before;
  }
});

test('Gmail: newsletters, auto-replies and no-reply senders are not answered', () => {
  const h = (name, value) => [{ name, value }];
  assert.match(autoMailReason(h('Auto-Submitted', 'auto-replied'), 'a@b.com'), /automatic/);
  assert.equal(autoMailReason(h('Auto-Submitted', 'no'), 'a@b.com'), null);
  assert.match(autoMailReason(h('List-Unsubscribe', '<mailto:x>'), 'news@shop.com'), /newsletter/);
  assert.match(autoMailReason(h('Precedence', 'bulk'), 'a@b.com'), /bulk/);
  assert.match(autoMailReason(h('Content-Type', 'multipart/report; report-type=delivery-status'), 'mail@host.com'), /bounce/);
  assert.match(autoMailReason(h('X-Failed-Recipients', 'x@y.com'), 'mail@host.com'), /bounce/);
  assert.match(autoMailReason([], 'no-reply@bank.com'), /no-reply/);
  assert.match(autoMailReason([], 'mailer-daemon@googlemail.com'), /no-reply/);
  assert.equal(autoMailReason([], 'nora@example.com'), null);
});

test('Gmail: message parsing (nested parts, HTML only, attachments, quoted history)', () => {
  const msg = {
    id: 'g1', threadId: 't1',
    payload: {
      headers: [{ name: 'From', value: '"Kamal Perera" <Kamal@Example.com>' }, { name: 'Subject', value: 'Price?' }, { name: 'Message-ID', value: '<abc@mail>' }],
      mimeType: 'multipart/mixed',
      parts: [
        { mimeType: 'multipart/alternative', parts: [{ mimeType: 'text/html', body: { data: b64('<p>How much is it?</p><div>On Mon, Bob wrote:</div>') } }] },
        { mimeType: 'application/pdf', filename: 'quote.pdf', body: { attachmentId: 'a1' } },
      ],
    },
  };
  const { gmailId, skip, input } = parseGmailMessage(msg);
  assert.equal(gmailId, 'g1');
  assert.equal(skip, null);
  assert.deepEqual(input.from, { email: 'kamal@example.com', name: 'Kamal Perera' });
  assert.match(input.text, /^How much is it\?/);
  assert.doesNotMatch(input.text, /Bob wrote/);
  assert.match(input.text, /\[Attachments: quote\.pdf\]/);
  assert.ok(input.needsHuman);
  assert.equal(input.rfcMessageId, '<abc@mail>');
});

test('Gmail: quoted history from Gmail, Outlook and wrapped lines is removed', () => {
  assert.equal(stripQuoted('Thanks!\r\n\r\nOn Mon, 1 Dec 2026 at 10:00, Bob <bob@x.com>\r\nwrote:\r\n> old'), 'Thanks!');
  assert.equal(stripQuoted('Yes please\n\n________________________________\nFrom: Shop\nSent: Monday'), 'Yes please');
  assert.equal(stripQuoted('See below\n-----Original Message-----\nold'), 'See below');
  assert.equal(htmlToText('A&amp;B&nbsp;&lt;3<br>next &#3523;'), 'A&B <3\nnext ස');
});

test('Gmail: replies encode Sinhala/Tamil subjects and bodies correctly', () => {
  assert.equal(encodeHeader('Hello'), 'Hello');
  const subject = encodeHeader('Re: මිල');
  assert.match(subject, /^=\?UTF-8\?B\?.+\?=$/);
  const mime = buildReplyMime({ to: 'a@b.com', subject: 'மிக நன்றி', body: 'வணக்கம்! '.repeat(20), inReplyTo: '<abc@mail>' });
  assert.match(mime, /Subject: =\?UTF-8\?B\?/);
  assert.match(mime, /In-Reply-To: <abc@mail>/);
  const [, body] = mime.split('\r\n\r\n');
  assert.ok(body.split('\r\n').every((line) => line.length <= 76));
  assert.equal(Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8'), 'வணக்கம்! '.repeat(20));
  const subj = Buffer.from(mime.match(/Subject: =\?UTF-8\?B\?(.+)\?=/)[1], 'base64').toString('utf8');
  assert.equal(subj, 'Re: மிக நன்றி');
});
