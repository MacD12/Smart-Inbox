/** German next to English: detection, the own brain and its safety checks, greetings, thank-you messages and the email layout. Never calls the real Claude. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
const { OFFLINE_LANGUAGES, contentSimilarity, detectLanguage, hasNegativeWords, keywordCategory, offlineAnalyze, personalizeGreeting } = await import('../src/services/ai.js');
const { renderEmail } = await import('../src/services/emailTemplate.js');
const { amounts, generalizeReply, namesAPerson, sameDetails } = await import('../src/services/learning.js');
const { READY, allPassed, computeReadiness, mayAnswer } = await import('../src/services/localBrain.js');
const { asksForAnswer, isAcknowledgement } = await import('../src/services/skip.js');

test('German is recognised in short messages, with and without umlauts', () => {
  for (const text of ['Was kostet das?', 'Preise bitte', 'Danke!', 'Hallo', 'Hallo!', 'Guten Tag', 'Moin', 'Habt ihr WLAN?', 'Wie viel?', 'Wo seid ihr?', 'Und Kinder?', 'Zimmer frei?', 'Ab wann?', 'Frühstück dabei?',
    'Fru\u0308hstu\u0308ck dabei?', 'Fruehstueck dabei?', 'Hi, was kostet eine Woche?', 'Ist Yoga inklusive und wie viele Personen sind im Kurs?', 'Surfkurs für 2 Anfänger']) assert.equal(detectLanguage(text), 'de', text);
});

test('other languages are not taken for German', () => {
  for (const text of ['Hi', 'Hello, how much is it?', 'Hallo, do you have free rooms?', 'Is breakfast included? Danke', 'Prices please', 'Wifi?', 'hallo im Anna, what is the price', 'ok', 'TS2 Camp 2 persons']) assert.equal(detectLanguage(text), 'en', text);
  assert.equal(detectLanguage('Hallo, wat kost een week met een kamer voor 2 personen?'), 'nl');
  assert.equal(detectLanguage('Hallo, kiyada dawasakata?'), 'singlish');
  assert.equal(detectLanguage('Bonjour, je voudrais une chambre'), 'fr');
});

test('own brain: German templates with "du", for WhatsApp and email', () => {
  assert.ok(OFFLINE_LANGUAGES.includes('de'));
  const ask = (text, channel = 'email', name = 'Anna Berg') => offlineAnalyze({ channel, contact: { name }, text, knowledge: [{ title: 'WLAN', tags: ['wlan'], content: 'Ja, WLAN ist kostenlos.' }, { title: 'Yoga', tags: ['yoga'], content: 'Yoga ist dabei.' }, { title: 'Pool', tags: ['pool'], content: 'Das Beach Camp hat einen Pool.' }], businessName: 'The Surfer' });
  assert.equal(ask('Habt ihr WLAN?').reply, 'Hallo Anna,\n\nvielen Dank für deine Nachricht an The Surfer.\n\nJa, WLAN ist kostenlos.\n\nWenn du noch Fragen hast, melde dich gern bei uns.');
  assert.equal(ask('Habt ihr WLAN?', 'whatsapp').reply, 'Hallo Anna, danke für deine Nachricht! Ja, WLAN ist kostenlos.');
  for (const channel of ['email', 'whatsapp']) for (const name of ['Anna Berg', '']) for (const text of ['Habt ihr WLAN?', 'Ich bin sehr enttäuscht, das war schrecklich', 'Die Buchung funktioniert nicht', 'Habt ihr ein Klavier?']) {
    const a = ask(text, channel, name);
    assert.equal(a.language, 'de', text);
    assert.match(a.reply, name ? /^Hallo Anna,/ : /^Hallo,/, text);
    assert.doesNotMatch(a.reply, /\b(Sie|Ihnen|Ihre?|Dear|Thank|team member)\b/, text);
  }
});

test('own brain: German complaints, payments and unhappy words are seen, also without umlauts', () => {
  const category = (text, expected) => assert.equal(keywordCategory(text), expected, text);
  for (const t of ['Ich bin nicht zufrieden', 'Ich bin enttäuscht', 'Ich bin enttaeuscht', 'Ich will mein Geld zurück', 'Das ist Betrug!']) category(t, 'complaint');
  for (const t of ['Kann ich mit Kreditkarte zahlen?', 'Ich habe die Anzahlung überwiesen', 'Bitte schickt mir eine Rechnung']) category(t, 'payment');
  category('Was kostet eine Woche?', 'lead');
  category('Wie ist die Adresse?', 'faq');
  category('Bekomme ich mein Geld zurück, wenn ich krank werde?', 'other'); // asks about the rules
  for (const t of ['Ich möchte stornieren', 'Der Lehrer war unfreundlich und schlecht', 'Ich warte immer noch', 'Ich habe mich verletzt', 'Das ist aergerlich', 'Bekomme ich eine Erstattung?']) assert.ok(hasNegativeWords(t), t);
  for (const t of ['Habt ihr freie Zimmer im Januar?', 'Könnt ihr Flüge empfehlen?', 'Ist Frühstück inklusive?', 'Do you have rooms in January?']) assert.ok(!hasNegativeWords(t), t);
});

test('own brain: numbers, days and "nicht" make two German questions different', () => {
  assert.ok(sameDetails('Habt ihr morgen Yoga?', 'Gibt es morgen Yoga?'));
  for (const [a, b] of [['Ist heute Yoga?', 'Ist morgen Yoga?'], ['Ist morgen Yoga?', 'Ist übermorgen Yoga?'], ['für zwei Personen', 'für drei Personen'], ['Ist Lunch dabei?', 'Ist Lunch nicht dabei?'], ['im März', 'im Mai'], ['Yoga am Montag', 'Yoga am Dienstag']]) assert.ok(!sameDetails(a, b), a);
  assert.ok(contentSimilarity('Könnt ihr mir bitte sagen, wie das Frühstück ist?', 'Wie ist das Frühstück?') > contentSimilarity('Wie ist das Frühstück?', 'Wie ist das Zimmer?'));
});

test('readiness: German rows follow the same rules as English ones', () => {
  const calls = (language, n, agreed) => Array.from({ length: n }, (_, i) => ({ message: `${language}${i}`, shadow: { category: 'faq', language, agreed: i < agreed } }));
  const row = (language, n, agreed, category = 'faq') => computeReadiness({ calls: calls(language, n, agreed).map((c) => ({ ...c, shadow: { ...c.shadow, category } })), ticked: [`faq:${language}`] })[0];
  for (const args of [[READY.minSamples, READY.minSamples], [READY.minSamples - 1, READY.minSamples - 1], [40, 30], [40, 40, 'complaint'], [40, 40, 'payment']]) {
    const { key: _k1, language: _l1, ticked: _t1, ...en } = row('en', ...args);
    const { key: _k2, language: _l2, ticked: _t2, ...de } = row('de', ...args);
    assert.deepEqual(de, en);
  }
  assert.equal(row('de', 30, 30).ready, true);

  // The whole checklist for a German question with a German example.
  const example = { _id: 'e1', customerMessage: 'Gibt es einen Parkplatz am Camp?', idealReply: 'Hallo,\n\nja, der Parkplatz am Camp ist für dich kostenlos.', category: 'faq', channel: 'any' };
  const may = (text, over = {}) => {
    const examples = [{ example: { ...example, ...over }, score: 1 }];
    return mayAnswer({ text, examples, local: offlineAnalyze({ channel: 'email', contact: { name: 'Jonas' }, text, examples }), settings: { localAnswering: 'on', localRows: ['faq:de'] }, row: { samples: 30, agreement: 1, ready: true } });
  };
  const failed = (checks) => checks.filter((c) => c.ok === false).map((c) => c.check);
  assert.deepEqual(failed(may(example.customerMessage)), []);
  assert.ok(allPassed(may(example.customerMessage)));
  assert.ok(failed(may(example.customerMessage, { idealReply: 'Hello,\n\nyes, the parking is free for you.' })).includes('reply_language'));
  assert.ok(failed(may(example.customerMessage, { idealReply: 'Liebe Anna,\n\nja, der Parkplatz ist für dich kostenlos.' })).includes('no_other_person'));
});

test('greetings: a saved German reply greets nobody, and the right name is put back', () => {
  for (const g of ['Hallo Anna,', 'Liebe Anna,', 'Lieber Jonas,', 'Hallo liebe Anna,', 'Lieber Herr Weber,', 'Sehr geehrte Frau Weber,', 'Hi Anna,', 'Hallo Anna Maria,']) {
    const reply = `${g}\n\nja, das Frühstück ist dabei.`;
    assert.ok(namesAPerson(reply), g);
    assert.equal(generalizeReply(reply), 'Hallo,\n\nja, das Frühstück ist dabei.', g);
  }
  assert.equal(generalizeReply('Hallo Anna! Ja, gerne.'), 'Hallo! Ja, gerne.');
  assert.equal(generalizeReply('Hi Anna,\n\nyes, it is included.'), 'Hi there,\n\nyes, it is included.', 'English stays English');
  for (const g of ['Hallo,', 'Hallo zusammen,', 'Hallo Team,', 'Liebe Gäste,', 'Lieber Gast,', 'Liebe Grüße,']) assert.ok(!namesAPerson(`${g}\n\nja.`), g);
  for (const g of ['Hallo,', 'Hallo', 'Hallo zusammen,', 'Lieber Gast,', 'Liebe Gäste,']) assert.equal(personalizeGreeting(`${g}\n\nja.`, 'Jonas Weber'), 'Hallo Jonas,\n\nja.', g);
  assert.equal(personalizeGreeting('Hallo,\n\nja.', ''), 'Hallo,\n\nja.');
  assert.equal(personalizeGreeting('Hello,\n\nyes.', 'Jonas'), 'Hello Jonas,\n\nyes.');
});

test('prices written the German way are read correctly', () => {
  assert.deepEqual([...amounts('1.180 € oder 390,50 EUR, ab 290 EUR.')], ['eur1180', 'eur390.5', 'eur290']);
  assert.deepEqual([...amounts('$1,200 and 1200 USD, 1,200.50 EUR, Rs. 2500')], ['usd1200', 'eur1200.5', 'lkr2500']);
});

test('German thank-you messages need no AI; a request for an answer does', () => {
  for (const t of ['Danke!', 'Ok, vielen Dank 🙏', 'Alles klar, danke dir', 'Super, danke euch']) assert.ok(isAcknowledgement(t), t);
  for (const t of ['Danke, und was kostet das?', 'Ja', 'Danke, bis morgen']) assert.ok(!isAcknowledgement(t), t);
  assert.ok(asksForAnswer('Bitte bestätige den Termin.'));
  assert.ok(!asksForAnswer('Wir freuen uns auf dich.'));
});

test('email: German sign-off, signature, price cards and booking button, by the language of the customer', () => {
  const branding = { enabled: true, brandName: 'The Surfer', signOff: 'Kind regards,', signatureName: 'The Surfer Team', bookingUrl: 'https://example.com/book' };
  const body = 'Hallo Anna,\n\nZIMMER FÜR ANFÄNGER\n- Bett im Schlafsaal: ab 390 EUR pro Person\n- Transfer: Preis auf Anfrage\n\nBis bald\n\nLiebe Grüße\nDein The Surfer Team';
  const de = renderEmail({ body, branding, language: 'de' });
  assert.match(de.text, /\n\nViele Grüße\nDein The Surfer Team\nThe Surfer/);
  assert.equal(de.text.match(/Grüße/g).length, 1, 'the sign-off in the reply is replaced, not doubled');
  for (const part of ['Viele Grüße', 'Dein The Surfer Team', '>ab 390 EUR</div>', 'pro Person', 'Preis auf Anfrage', 'Pakete ansehen und online buchen', 'ZIMMER FÜR ANFÄNGER']) assert.ok(de.html.includes(part), part);
  const en = renderEmail({ body: 'Dear Anna,\n\nYes.', branding, language: 'en' });
  assert.match(en.text, /Kind regards,\nThe Surfer Team/);
  assert.match(renderEmail({ body: 'Hallo,\n\nja.', branding: { ...branding, signatureName: 'Dilan' }, language: 'de' }).text, /Viele Grüße\nDilan\n/, 'an own name stays');
});
