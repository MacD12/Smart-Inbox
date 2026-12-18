import { test } from 'node:test';
import assert from 'node:assert/strict';
import nodemailer from 'nodemailer';
import { config } from '../src/config.js';
import { parseRawEmail, buildImapReply, explainMailError, sendImapReply } from '../src/channels/imap.js';
import { emailProvider } from '../src/channels/email.js';

const compose = async (mail) => (await nodemailer.createTransport({ streamTransport: true, buffer: true }).sendMail(mail)).message;
const logo = { filename: 'logo.png', content: Buffer.from('x'), cid: 'logo@sig', contentDisposition: 'inline' };

test('IMAP: a normal customer email becomes a pipeline input', async () => {
  const raw = await compose({
    from: '"Kamal Perera" <Kamal@Example.com>', to: 'hello@sanityfix.com', subject: 'මිල කීයද?',
    text: 'How much is a website?\n\nOn Mon, 1 Dec 2026, Shop wrote:\n> old text',
    html: '<p>How much is a website?</p><img src="cid:logo@sig">', attachments: [logo],
    messageId: '<m1@example.com>',
  });
  const { skip, input, uid } = await parseRawEmail(raw, { uid: 7, ownAddress: 'hello@sanityfix.com' });
  assert.equal(uid, 7);
  assert.equal(skip, null);
  assert.deepEqual(input.from, { email: 'kamal@example.com', name: 'Kamal Perera' });
  assert.equal(input.subject, 'මිල කීයද?');
  assert.equal(input.text, 'How much is a website?'); // quoted history removed, signature logo is not an attachment
  assert.equal(input.needsHuman, undefined);
  assert.equal(input.externalId, '<m1@example.com>');
  assert.equal(input.externalThreadId, 'mid:<m1@example.com>');
  assert.equal(input.rfcReferences, '<m1@example.com>');
});

test('IMAP: replies keep the thread of the first message', async () => {
  const raw = await compose({
    from: 'kamal@example.com', to: 'hello@sanityfix.com', subject: 'Re: Price', text: 'Thanks!',
    messageId: '<m3@example.com>', inReplyTo: '<r2@sanityfix.com>', references: ['<m1@example.com>', '<r2@sanityfix.com>'],
  });
  const { input } = await parseRawEmail(raw, { uid: 9 });
  assert.equal(input.externalThreadId, 'mid:<m1@example.com>');
  assert.equal(input.rfcReferences, '<m1@example.com> <r2@sanityfix.com> <m3@example.com>');
});

test('IMAP: real attachments go to a person; auto-mail and own mail are skipped', async () => {
  const withFile = await parseRawEmail(await compose({ from: 'a@x.com', to: 'b@y.com', subject: 's', text: 'See file', attachments: [{ filename: 'brief.pdf', content: Buffer.from('%PDF') }] }), { uid: 1 });
  assert.match(withFile.input.text, /\[Attachments: brief\.pdf\]/);
  assert.ok(withFile.input.needsHuman);

  const ooo = await parseRawEmail(await compose({ from: 'a@x.com', to: 'b@y.com', subject: 'Out of office', text: 'Away', headers: { 'Auto-Submitted': 'auto-replied' } }), { uid: 2 });
  assert.match(ooo.skip, /automatic/);
  const news = await parseRawEmail(await compose({ from: 'news@shop.com', to: 'b@y.com', subject: 'Sale', text: 'Buy', list: { unsubscribe: 'https://shop.com/u' } }), { uid: 3 });
  assert.match(news.skip, /newsletter/);
  const self = await parseRawEmail(await compose({ from: 'Hello@SanityFix.com', to: 'x@y.com', subject: 's', text: 't' }), { uid: 4, ownAddress: 'hello@sanityfix.com' });
  assert.equal(self.skip, 'sent from this mailbox');
});

test('IMAP: outgoing replies are threaded and encode Sinhala/Tamil', async () => {
  const before = { ...config.imap };
  Object.assign(config.imap, { user: 'hello@sanityfix.com', fromName: 'Sanity Fix' });
  try {
    const { raw, messageId } = await buildImapReply({
      to: 'kamal@example.com', subject: 'மிக நன்றி', body: 'வணக்கம்!', inReplyTo: '<m3@example.com>', references: '<m1@example.com> <m3@example.com>',
    });
    assert.match(messageId, /^<[0-9a-f-]+@sanityfix\.com>$/);
    const { simpleParser } = await import('mailparser');
    const p = await simpleParser(raw);
    assert.equal(p.subject, 'Re: மிக நன்றி');
    assert.equal(p.text.trim(), 'வணக்கம்!');
    assert.equal(p.from.value[0].name, 'Sanity Fix');
    assert.equal(p.inReplyTo, '<m3@example.com>');
    assert.deepEqual(p.references, ['<m1@example.com>', '<m3@example.com>']);
    const fresh = await buildImapReply({ to: 'a@b.com', subject: 'Smart Inbox test', body: 'x', isReply: false });
    assert.equal((await simpleParser(fresh.raw)).subject, 'Smart Inbox test');
  } finally {
    Object.assign(config.imap, before);
  }
});

test('IMAP: sending is simulated until the mailbox is configured, and always in tests; errors are readable', async () => {
  // Never a real send from a test: with the mailbox switched off, and also with the live mailbox from .env.
  const before = { ...config.imap };
  try {
    Object.assign(config.imap, { host: '', user: '', password: '' });
    assert.equal((await sendImapReply({ to: 'test@example.invalid', subject: 'x', body: 'y' })).simulated, true);
  } finally {
    Object.assign(config.imap, before);
  }
  assert.equal(config.testRun, true);
  assert.equal((await sendImapReply({ to: 'test@example.invalid', subject: 'x', body: 'y' })).simulated, true);
  assert.match(explainMailError({ authenticationFailed: true }, 'imap'), /EMAIL_PASSWORD/);
  assert.match(explainMailError({ code: 'EAUTH', response: '535 Authentication failed' }, 'smtp'), /outgoing server/);
  assert.match(explainMailError({ code: 'ENOTFOUND' }, 'imap'), /not found/);
  assert.match(explainMailError({ code: 'ETIMEDOUT' }, 'smtp'), /SECURE/);
});

test('email provider: IMAP when its settings are filled in, else Gmail; EMAIL_PROVIDER wins', () => {
  const before = { ...config.imap };
  const prov = config.emailProvider;
  try {
    Object.assign(config.imap, { host: '', user: '', password: '' });
    config.emailProvider = '';
    assert.equal(emailProvider(), 'gmail');
    Object.assign(config.imap, { host: 'mail.spacemail.com', user: 'a@b.com', password: 'x' });
    assert.equal(emailProvider(), 'imap');
    config.emailProvider = 'gmail';
    assert.equal(emailProvider(), 'gmail');
  } finally {
    Object.assign(config.imap, before);
    config.emailProvider = prov;
  }
});
