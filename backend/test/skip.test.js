/** Messages that need no AI call: short acknowledgements, blocked contacts and channels that are off. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACKNOWLEDGEMENTS, asksForAnswer, isAcknowledgement, skipReason } from '../src/services/skip.js';

test('every entry of the word list counts as an acknowledgement; the extra words alone do not', () => {
  const { extra, ...words } = ACKNOWLEDGEMENTS;
  for (const w of Object.values(words).flat()) assert.ok(isAcknowledgement(w), w);
  for (const w of extra) {
    assert.equal(isAcknowledgement(w), false, w);
    assert.ok(isAcknowledgement(`ok ${w}`), `ok ${w}`);
  }
});

test('the ways people really write them', () => {
  for (const text of [
    'Ok', 'OK!', 'okkkk', 'Thanks.', 'Thank you so much!!', 'ok, thank you very much sir 🙏', 'Thanks 👍🏽👍🏽', '👍', '🙏🙏🙏', '❤️', 'Great, thanks a lot :)',
    'hari machan', 'ela ela', 'bohoma sthuthi', 'Hari ayya, bohoma isthuthi 🙏',
    'හරි', 'හරි, බොහොම ස්තූතියි', 'ස්තුතියි මචන් 🙏', 'சரி நன்றி', 'ரொம்ப நன்றி!', 'ok romba nandri',
  ]) assert.ok(isAcknowledgement(text), text);
});

test('anything with a question, a fact, a wish or a bad mood goes to the agent', () => {
  for (const text of [
    '', '   ', '?', 'ok?', '👍?', 'Ok, what time?', 'ok 2 people', 'Thanks, see you at 9', 'yes', 'yes please', 'sure', 'no thanks', 'ok but it is too expensive', 'ok :(', '👎', '😡',
    'Thanks for nothing', 'thank you, can you send the price', 'kiyada', 'hari kiyada', 'හරි කීයද', 'சரி விலை என்ன', 'ඔව්', 'ஆமாம்', '[image received]', `thanks ${'thanks '.repeat(20)}`,
  ]) assert.equal(isAcknowledgement(text), false, text);
});

test('"ok" after our question is an answer; a link with a "?" is not a question', () => {
  for (const q of ['Shall I book it for you?', 'ඔබට එය වෙන් කරන්නද?', 'Please confirm the dates.', 'Book it? https://x.com']) assert.ok(asksForAnswer(q), q);
  for (const s of ['We are open 9 to 6.', 'See https://x.com/book?id=3', 'Please let us know if you have any other questions.']) assert.equal(asksForAnswer(s), false, s);
});

test('when a message is skipped', () => {
  const settings = { channelModes: { email: 'draft', whatsapp: 'off' } };
  const ours = { direction: 'outbound', body: 'We are open 9 to 6.' };
  const kind = (over) => skipReason({ text: 'ok', channel: 'email', contact: {}, settings, previous: ours, ...over })?.kind ?? null;
  assert.equal(kind({}), 'acknowledgement');
  assert.equal(kind({ previous: null }), null, 'the first message of a chat');
  assert.equal(kind({ previous: { direction: 'inbound', body: 'What time do you open?' } }), null, 'our answer is still missing');
  assert.equal(kind({ previous: { direction: 'outbound', body: 'Shall I book it?' } }), null);
  assert.equal(kind({ needsHuman: 'a photo' }), null);
  assert.equal(kind({ text: 'What is the price?' }), null);
  assert.equal(kind({ text: 'What is the price?', contact: { blocked: true } }), 'off');
  assert.equal(kind({ text: 'What is the price?', channel: 'whatsapp' }), 'off');
});
