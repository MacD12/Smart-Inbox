import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offlineAnalyze, detectLanguage, normalizeLanguage, languageName, ANALYSIS_SCHEMA } from '../src/services/ai.js';
import { parseWebhook } from '../src/channels/whatsapp.js';
import { stripQuoted } from '../src/channels/gmail.js';

const kb = [{ title: 'Opening hours', tags: ['hours', 'open'], content: 'We are open Monday to Friday, 9am to 6pm.' }];

test('language detection: English, Sinhala, Singlish, Tamil', () => {
  assert.equal(detectLanguage('What are your hours?'), 'en');
  assert.equal(detectLanguage('ඔබට කොහොමද?'), 'si');
  assert.equal(detectLanguage('machan mata website ekak ona'), 'singlish');
  assert.equal(detectLanguage('வணக்கம்'), 'ta');
});

test('language detection: other scripts and Latin-script languages', () => {
  assert.equal(detectLanguage('Здравствуйте, есть свободный номер?'), 'ru');
  assert.equal(detectLanguage('你好，有房间吗？'), 'zh');
  assert.equal(detectLanguage('こんにちは、部屋はありますか'), 'ja');
  assert.equal(detectLanguage('مرحبا، هل لديكم غرفة؟'), 'ar');
  assert.equal(detectLanguage('नमस्ते, क्या कमरा उपलब्ध है?'), 'hi');
  assert.equal(detectLanguage('Guten Tag, ich hätte gerne ein Zimmer, bitte'), 'de');
  assert.equal(detectLanguage('Bonjour, je voudrais une chambre pour deux nuits'), 'fr');
  assert.equal(detectLanguage('Hola, quiero una habitación para dos noches'), 'es');
  // English with a stray foreign-looking word stays English
  assert.equal(detectLanguage('Is the room for one person available?'), 'en');
});

test('normalizeLanguage keeps valid codes and rejects junk', () => {
  assert.equal(normalizeLanguage('EN'), 'en');
  assert.equal(normalizeLanguage('pt-BR'), 'pt-br');
  assert.equal(normalizeLanguage('singlish'), 'singlish');
  assert.equal(normalizeLanguage('English please'), 'other');
  assert.equal(normalizeLanguage(undefined), 'other');
});

test('offline replies use the customer language, else the default language', () => {
  const si = offlineAnalyze({ channel: 'email', contact: { name: 'Nimal' }, text: 'ආයුබෝවන්', knowledge: kb, businessName: 'Acme' });
  assert.equal(si.language, 'si');
  assert.match(si.reply, /ආයුබෝවන් Nimal/);
  assert.match(si.reply, /Acme සමඟ/); // business named in the Sinhala text; the sign-off comes from the email signature
  assert.match(si.reply, /^ආයුබෝවන් Nimal,\n\n/, 'email greeting on its own line');

  const ta = offlineAnalyze({ channel: 'whatsapp', contact: {}, text: 'வணக்கம்', knowledge: kb });
  assert.match(ta.reply, /^வணக்கம்/);

  // Russian has no offline template: falls back to the default language (Tamil here)
  const ru = offlineAnalyze({ channel: 'whatsapp', contact: {}, text: 'Здравствуйте', knowledge: kb, defaultLanguage: 'ta' });
  assert.equal(ru.language, 'ru');
  assert.match(ru.reply, /^வணக்கம்/);
});

test('system prompt language names', () => {
  assert.equal(languageName('si'), 'Sinhala');
  assert.equal(languageName('ta'), 'Tamil');
  assert.match(languageName('singlish'), /Singlish/);
});

test('FAQ answered from knowledge base with high confidence', () => {
  const a = offlineAnalyze({ channel: 'whatsapp', contact: { name: 'Nimal' }, text: 'What are your opening hours?', knowledge: kb });
  assert.equal(a.category, 'faq');
  assert.equal(a.needs_human, false);
  assert.ok(a.confidence >= 0.85);
  assert.match(a.reply, /9am to 6pm/);
});

test('complaint goes to a human with negative sentiment', () => {
  const a = offlineAnalyze({ channel: 'email', contact: {}, text: 'I am not happy, I want a refund', knowledge: kb });
  assert.equal(a.category, 'complaint');
  assert.equal(a.needs_human, true);
  assert.equal(a.sentiment, 'negative');
});

test('support request creates a task', () => {
  const a = offlineAnalyze({ channel: 'email', contact: {}, text: 'Our site is not working', knowledge: kb });
  assert.equal(a.category, 'support');
  assert.ok(a.task_title);
});

test('offline output matches the Claude schema keys', () => {
  const a = offlineAnalyze({ channel: 'email', contact: {}, text: 'hello', knowledge: kb });
  for (const key of ANALYSIS_SCHEMA.required) assert.ok(key in a, `missing ${key}`);
});

test('WhatsApp webhook parsing', () => {
  const payload = { entry: [{ changes: [{ value: {
    contacts: [{ wa_id: '94771234567', profile: { name: 'Nimal' } }],
    messages: [
      { from: '94771234567', id: 'wamid.1', type: 'text', text: { body: 'Hello' } },
      { from: '94771234567', id: 'wamid.2', type: 'audio', audio: {} },
    ],
  } }] }] };
  const msgs = parseWebhook(payload);
  assert.equal(msgs.length, 2);
  assert.deepEqual(msgs[0].from, { phone: '94771234567', name: 'Nimal' });
  assert.equal(msgs[0].text, 'Hello');
  assert.equal(msgs[1].text, '[voice message received]');
  assert.ok(msgs[1].needsHuman, 'voice notes must go to a person');
});

test('email quoted history is stripped', () => {
  assert.equal(stripQuoted('Thanks!\n\nOn Mon, 1 Dec 2026, Bob wrote:\n> old'), 'Thanks!');
});

test('offline brain: complaints and payment questions are recognised, knowledge is matched by topic', async () => {
  const { findKnowledge } = await import('../src/services/ai.js');
  const kb = [
    { title: 'Surf lessons: price', tags: ['lesson', 'lessons', 'price'], content: 'Lessons are $15 per person. Take 1 or 2 lessons a day.' },
    { title: 'Kids and minimum age', tags: ['kids', 'children', 'son', 'daughter', 'age'], content: 'The best age to start is 6 to 8.' },
    { title: 'What to bring', tags: ['bring', 'towel', 'swimwear'], content: 'Bring swimwear, sunscreen and a towel. You may need your own board.' },
    { title: 'Booking', tags: ['book', 'booking', 'advance'], content: 'We recommend booking in advance.' },
  ];
  assert.equal(findKnowledge('My son is 7. Is he old enough, what is the minimum age?', kb).title, 'Kids and minimum age');
  assert.equal(findKnowledge('What should I bring?', kb).title, 'What to bring');
  assert.equal(findKnowledge('Do I need to book in advance?', kb).title, 'Booking');
  assert.equal(findKnowledge('Hi there, can you help me?', kb), null); // nothing specific: no off-topic answer
  assert.equal(findKnowledge('anything', []), null);

  const complaint = offlineAnalyze({ channel: 'email', text: 'The instructor never came. I want my money back.', knowledge: kb });
  assert.equal(complaint.category, 'complaint');
  assert.equal(complaint.needs_human, true);
  assert.doesNotMatch(complaint.reply, /\$15/); // never answers a complaint with a price list
  const pay = offlineAnalyze({ channel: 'email', text: 'Can I pay by card or cash? Do you need a deposit?', knowledge: kb });
  assert.equal(pay.category, 'payment');
  assert.equal(pay.needs_human, true);
  assert.notEqual(offlineAnalyze({ channel: 'email', text: 'Do I need to book in advance?', knowledge: kb }).category, 'payment');
});

test('offline brain: a weak match is a best guess for a person, an unknown topic gets no knowledge answer', async () => {
  const { rankKnowledge } = await import('../src/services/ai.js');
  const kb = [
    { title: 'Is there Wi-Fi?', tags: ['wifi', 'internet'], content: 'Yes, free high-speed Wi-Fi.' },
    { title: 'Do I need to be fit or a strong swimmer?', tags: ['swim', 'swimmer', 'fit'], content: 'You should be able to swim.' },
    { title: 'What is Freedom Surf School?', tags: ['about'], content: 'A surf school in Weligama.' },
    { title: 'Is there a supermarket nearby?', tags: ['supermarket', 'nearby'], content: 'Yes, in Weligama town.' },
  ];
  const [top] = rankKnowledge('Is the wifi fast?', kb);
  assert.equal(top.item.title, 'Is there Wi-Fi?');
  assert.ok(top.coverage >= 0.45, 'the whole question is about wifi');

  // "massage" is in no item: no answer from the knowledge base, a person replies
  const none = offlineAnalyze({ channel: 'email', text: 'Can I get a massage?', knowledge: kb });
  assert.match(none.reason, /No matching knowledge/);
  assert.equal(none.needs_human, true);

  // "gym" and "pool" are unknown, only "nearby" matches: drafted as a best guess, always checked by a person
  const guess = offlineAnalyze({ channel: 'email', text: 'Is there a gym or a pool nearby?', knowledge: kb });
  assert.match(guess.reason, /^Best guess from knowledge base: "Is there a supermarket nearby\?"/);
  assert.equal(guess.needs_human, true);
  assert.ok(guess.confidence <= 0.5);
});

test('offline brain: "a team member confirms" items always wait for a person', () => {
  const kb = [
    { title: 'What is your cancellation policy?', tags: ['cancel', 'cancellation', 'cancellation policy'], handoff: true, content: 'Our team will confirm this for you.' },
    { title: 'Is there Wi-Fi?', tags: ['wifi'], content: 'Yes, free Wi-Fi.' },
    { title: 'What boards do you have?', tags: ['boards'], content: 'Soft-tops and hard boards.' },
    { title: 'Where are you?', tags: ['location'], content: 'Weligama Bay.' },
  ];
  const a = offlineAnalyze({ channel: 'email', text: 'What is your cancellation policy?', knowledge: kb });
  assert.match(a.reason, /a team member confirms this/);
  assert.equal(a.needs_human, true);
  assert.match(a.reply, /Our team will confirm this for you/);
  // "If I cancel, do I get my money back?" asks about the policy: not a complaint
  const policy = offlineAnalyze({ channel: 'email', text: 'If I cancel, do I get a refund?', knowledge: kb });
  assert.notEqual(policy.category, 'complaint');
  assert.match(policy.reason, /cancellation policy/);
  assert.equal(offlineAnalyze({ channel: 'email', text: 'I want my money back, this was terrible', knowledge: kb }).category, 'complaint');
});

test('offline brain: questions with "help" or "is that a problem" are not fault reports', () => {
  assert.notEqual(offlineAnalyze({ channel: 'email', text: 'Can you help me with transport to Kandy?', knowledge: kb }).category, 'support');
  assert.notEqual(offlineAnalyze({ channel: 'email', text: 'My girlfriend never surfed, is that a problem?', knowledge: kb }).category, 'support');
  assert.equal(offlineAnalyze({ channel: 'email', text: 'There is a problem with my booking page, it shows an error', knowledge: kb }).category, 'support');
});

test('offline brain: words only match their own forms ("part" is not "partner", "pack" is not "package")', async () => {
  const { findKnowledge } = await import('../src/services/ai.js');
  const kb = [
    { title: 'Can a non-surfing partner stay with me?', tags: ['partner', 'wife'], content: 'Usually yes, at a room-only or breakfast rate.' },
    { title: 'Is breakfast included?', tags: ['breakfast', 'included'], content: 'Yes, with every surf-and-stay package.' },
    { title: 'What should I pack?', tags: ['packing', 'what to pack'], content: 'Light clothes and swimwear.' },
    { title: 'Surf lessons', tags: ['lesson', 'lessons'], content: 'Lessons are 1 hour.' },
  ];
  assert.equal(findKnowledge('Is breakfast part of the package?', kb).title, 'Is breakfast included?');
  assert.equal(findKnowledge('Do you have a lesson?', kb).title, 'Surf lessons'); // lesson / lessons still match
});

test('offline brain: an approved example is reused only when its meaningful words match', async () => {
  const { contentSimilarity } = await import('../src/services/ai.js');
  const { pickExamples } = await import('../src/services/training.js');
  const example = { _id: 'e1', customerMessage: 'How much is a surf lesson?', idealReply: 'Dear Guest,\n\nOur surf lessons are $15.', channel: 'any' };
  const guidingKb = [{ title: 'What is surf guiding?', tags: ['guiding', 'surf guiding'], content: 'A half-day or full-day trip, from $30 per person.' }];
  assert.ok(contentSimilarity('How much is surf guiding?', example.customerMessage) < 0.6);
  const text = 'How much is surf guiding?';
  const a = offlineAnalyze({ channel: 'email', text, knowledge: guidingKb, examples: pickExamples(text, [example]) });
  assert.doesNotMatch(a.reason, /training example/, 'the lesson answer is not reused for guiding');
  assert.match(a.reply, /\$30/);
  const same = offlineAnalyze({ channel: 'email', text: 'how much is a surf lesson', knowledge: guidingKb, examples: pickExamples('how much is a surf lesson', [example]) });
  assert.match(same.reason, /training example/);
});

test('offline brain: a match on answer-text words only ("Sri Lanka") is a best guess, not a confident answer', () => {
  const kb = [
    { title: 'Can you help with transport after my stay?', tags: ['after my stay', 'next destination', 'ella'], content: 'Yes. Our travel service arranges drivers and tours around Sri Lanka.' },
    { title: 'What kind of wave is Weligama?', tags: ['wave', 'waves', 'beach break'], content: 'A sandy beach break with small, gentle waves.' },
    { title: 'Do you have accommodation?', tags: ['accommodation', 'villa', 'stay'], content: 'Yes, at our surf villa.' },
    { title: 'Is there Wi-Fi?', tags: ['wifi', 'internet'], content: 'Yes, free high-speed Wi-Fi.' },
    { title: 'Surf lessons', tags: ['lesson', 'lessons'], content: 'Lessons are 2 hours, surfing in small groups.' },
  ];
  const text = 'Why Sri Lanka Is a Perfect Destination for Surfing ??';
  const guess = offlineAnalyze({ channel: 'email', text, knowledge: kb });
  assert.doesNotMatch(guess.reason, /^Answered from knowledge base/);
  assert.equal(guess.needs_human, true);
  assert.ok(guess.confidence <= 0.5);
  // With an item that is about the question, it answers from that item.
  const why = { title: 'Why is Sri Lanka good for surfing?', tags: ['why sri lanka', 'destination', 'perfect', 'good for surfing'], content: 'Small, consistent, gentle waves and a long surf season.' };
  const answered = offlineAnalyze({ channel: 'email', text, knowledge: [...kb, why] });
  assert.match(answered.reason, /^Answered from knowledge base: "Why is Sri Lanka good for surfing\?"/);
  // A question the transport item is really about still gets a normal answer.
  assert.match(offlineAnalyze({ channel: 'email', text: 'Can you help with transport after my stay?', knowledge: kb }).reason, /^Answered from knowledge base: "Can you help with transport/);
});
