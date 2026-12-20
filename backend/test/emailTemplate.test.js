import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseBlocks, renderEmail, stripSignOff } from '../src/services/emailTemplate.js';
import { buildReplyMime } from '../src/channels/gmail.js';
import { buildImapReply } from '../src/channels/imap.js';
import { offlineAnalyze, personalizeGreeting } from '../src/services/ai.js';

const branding = {
  enabled: true, brandName: 'Freedom Surf School', tagline: 'Weligama, Sri Lanka', logoUrl: 'https://example.com/logo.png',
  brandColor: '#005ba9', accentColor: '#ea6a0a', signOff: 'Warm regards,', signatureName: 'The Freedom Surf School Team',
  phone: '+94 76 986 4839', email: 'hello@example.com', website: 'freedomsrilanka.com', instagram: '@freedomsurflk', address: 'Weligama Bay',
};

test('a sign-off written into the reply is removed (the signature adds one)', () => {
  assert.equal(stripSignOff('Dear Ann,\n\nSee you soon.\n\nBest regards,\nFreedom Sri Lanka team'), 'Dear Ann,\n\nSee you soon.');
  assert.equal(stripSignOff('Hi\n\nThanks,\nTeam\n'), 'Hi');
  assert.equal(stripSignOff('Dear Ann,\n\nThank you for your patience while we check.'), 'Dear Ann,\n\nThank you for your patience while we check.');
});

test('branded email: header, signature, contacts, links, escaping', () => {
  const { text, html } = renderEmail({ body: 'Dear Ann,\n\nLessons are $15 <each>.\nBook at https://freedomsrilanka.com\n\nBest regards,\nOld team', branding, language: 'en' });
  assert.match(html, /FREEDOM SURF SCHOOL|Freedom Surf School/);
  assert.match(html, /src="https:\/\/example.com\/logo.png"/);
  assert.match(html, /Warm regards,/);
  assert.match(html, /href="https:\/\/wa.me\/94769864839"/);
  assert.match(html, /href="https:\/\/www.instagram.com\/freedomsurflk\/"/);
  assert.match(html, /<a href="https:\/\/freedomsrilanka.com"/);
  assert.match(html, /\$15 &lt;each&gt;/, 'reply text is escaped');
  assert.doesNotMatch(html, /Old team/);
  assert.match(text, /^Dear Ann,/);
  assert.match(text, /Warm regards,\nThe Freedom Surf School Team\nFreedom Surf School/);
  assert.match(text, /WhatsApp: \+94 76 986 4839/);
  assert.doesNotMatch(text, /Best regards/);
});

test('sign-off follows the customer language; branding can be switched off', () => {
  assert.match(renderEmail({ body: 'ආයුබෝවන්', branding, language: 'si' }).text, /සුභ පැතුම් සමඟ,/);
  assert.match(renderEmail({ body: 'வணக்கம்', branding, language: 'ta' }).text, /அன்புடன்,/);
  const off = renderEmail({ body: 'Plain reply', branding: { ...branding, enabled: false } });
  assert.deepEqual(off, { text: 'Plain reply', html: null });
});

test('unsafe logo links and colours are ignored', () => {
  const { html } = renderEmail({ body: 'x', branding: { ...branding, logoUrl: 'javascript:alert(1)', brandColor: 'red;x' } });
  assert.doesNotMatch(html, /javascript:/);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /#0f766e/);
});

test('Gmail and SMTP replies carry both the text and the branded HTML', async () => {
  const { text, html } = renderEmail({ body: 'Dear Ann,\n\nHello', branding });
  const mime = buildReplyMime({ to: 'a@b.com', subject: 'Lessons', body: text, html, inReplyTo: '<x@y>' });
  assert.match(mime, /multipart\/alternative; boundary="alt_/);
  assert.match(mime, /Content-Type: text\/plain/);
  assert.match(mime, /Content-Type: text\/html/);
  assert.match(mime, /In-Reply-To: <x@y>/);
  const { raw } = await buildImapReply({ to: 'a@b.com', subject: 'Lessons', body: text, html, isReply: true });
  const s = raw.toString();
  assert.match(s, /multipart\/alternative/);
  assert.match(s, /text\/html/);
});

test('saved replies get the customer first name in the greeting', () => {
  assert.equal(personalizeGreeting('Dear Guest,\n\nHello there', 'Yesith Perera'), 'Dear Yesith,\n\nHello there');
  assert.equal(personalizeGreeting('ආයුබෝවන්,\n\nx', 'Nimal'), 'ආයුබෝවන් Nimal,\n\nx');
  assert.equal(personalizeGreeting('Dear Guest,\n\nx', ''), 'Dear Guest,\n\nx');
  assert.equal(personalizeGreeting('Hello world, this is one line', 'Ann'), 'Hello world, this is one line');
});

test('offline brain writes formal emails without its own sign-off', () => {
  const knowledge = [{ title: 'Surf lessons', content: 'Our surf lessons are $15 per person.', tags: ['lesson', 'price'] }];
  const r = offlineAnalyze({ channel: 'email', contact: { name: 'Yesith Perera' }, text: 'How much is a surf lesson?', knowledge, businessName: 'Freedom Surf School' });
  assert.match(r.reply, /^Dear Yesith,\n\nThank you for contacting Freedom Surf School\./);
  assert.match(r.reply, /\$15/);
  assert.doesNotMatch(r.reply, /regards/i);
  const chat = offlineAnalyze({ channel: 'whatsapp', contact: { name: 'Yesith' }, text: 'How much is a surf lesson?', knowledge, businessName: 'Freedom Surf School' });
  assert.match(chat.reply, /^Hi Yesith, thanks for reaching out!/);
});

// ---- Layout: price lists become package cards ----

const PRICE_REPLY = [
  'Dear Ravindu,',
  '',
  'Thank you for contacting Acme Surf.',
  '',
  'Here are all our packages and prices.',
  '',
  'SURF + STAY (minimum 3 nights)',
  '- SURF RELAX: $55 per night',
  '  Surf, relax and explore',
  '  1 surf lesson per day · Accommodation & breakfast',
  '- ROOM: price on request',
  '',
  '- BOARD RENTAL: $2.50 per board, per hour',
  '',
  'What to bring:',
  '- Sunscreen',
  '- A towel',
  '',
  'Tell us your dates. **We reply fast.**',
].join('\n');

test('the reply text is read into headings, lists with details, and paragraphs', () => {
  const blocks = parseBlocks(PRICE_REPLY);
  assert.deepEqual(blocks.map((b) => b.type), ['text', 'text', 'text', 'heading', 'list', 'list', 'text', 'list', 'text']);
  assert.deepEqual(blocks[3], { type: 'heading', title: 'SURF + STAY', note: 'minimum 3 nights' });
  assert.deepEqual(blocks[4].items[0], { text: 'SURF RELAX: $55 per night', details: ['Surf, relax and explore', '1 surf lesson per day · Accommodation & breakfast'] });
  // Not headings: a normal sentence, a Sinhala line with "USD", a short shout
  assert.ok(parseBlocks('මිල USD 15 කි.\nOK\nThank you.').every((b) => b.type === 'text'));
});

test('a camp title with a long dash is a heading too, and gets its title bar', () => {
  const [heading, list] = parseBlocks('BEACH CAMP – DOUBLE/TWIN ROOM\n- MODERATE SURF: 490 EUR per person');
  assert.deepEqual([heading.type, heading.title, list.type], ['heading', 'BEACH CAMP – DOUBLE/TWIN ROOM', 'list']);
  assert.equal(parseBlocks('SOUL SURFER CAMP — SHARED ROOM (7 nights):')[0].note, '7 nights');
  assert.equal(parseBlocks('Beach Camp – our favourite')[0].type, 'text');
});

test('prices become package cards with a price badge, features become a ✓ list', () => {
  const { html, text } = renderEmail({ body: PRICE_REPLY, branding: { ...branding, bookingUrl: 'https://acme.example/#/book-now' } });
  assert.match(html, />SURF \+ STAY<\/span><span[^>]*>&nbsp;&middot;&nbsp;minimum 3 nights</);
  assert.match(html, /font-weight:700;letter-spacing:0\.3px;">SURF RELAX<\/div>/);
  assert.match(html, /font-size:20px;[^"]*">\$55<\/div><div[^>]*>per night<\/div>/);
  assert.match(html, /&#10003;<\/span>&nbsp;1 surf lesson per day<\/span>/);
  assert.match(html, /&#10003;<\/span>&nbsp;Accommodation &amp; breakfast<\/span>/);
  assert.match(html, />On request</);
  assert.match(html, />\$2\.50<\/div><div[^>]*>per board, per hour</);
  // An ordinary list stays a bullet list; bold works
  assert.match(html, /&#8226;<\/td><td style="padding:2px 0;">Sunscreen/);
  assert.match(html, /<strong>We reply fast\.<\/strong>/);
  // Booking button (prices + booking page), also in the plain text
  assert.match(html, /href="https:\/\/acme\.example\/#\/book-now"[^>]*>View packages and book online &rarr;<\/a>/);
  assert.match(text, /View packages and book online: https:\/\/acme\.example\/#\/book-now/);
  assert.doesNotMatch(text, /\*\*/);
  // Inbox preview line: the message, not the greeting or the header
  assert.match(html, /<div style="display:none;[^>]*>Thank you for contacting Acme Surf\. Here are all our packages/);
});

test('no booking button without prices or without a booking page; unsafe booking links are ignored', () => {
  const noPrices = renderEmail({ body: 'Dear Ann,\n\nWe open at 6am.', branding: { ...branding, bookingUrl: 'https://acme.example/book' } });
  assert.doesNotMatch(noPrices.html, /book online/);
  const noPage = renderEmail({ body: PRICE_REPLY, branding });
  assert.doesNotMatch(noPage.html, /book online/);
  const unsafe = renderEmail({ body: PRICE_REPLY, branding: { ...branding, bookingUrl: 'javascript:alert(1)' } });
  assert.doesNotMatch(unsafe.html, /javascript:/);
  const si = renderEmail({ body: PRICE_REPLY, branding: { ...branding, bookingUrl: 'https://acme.example/book' }, language: 'si' });
  assert.match(si.html, /පැකේජ බලා online වෙන්කරවා ගන්න/);
});
