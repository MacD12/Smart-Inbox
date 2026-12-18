/** Quotes for booking and price questions, built from the live package list (services/quote.js). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildQuote, readRequest, readDates, dateLabel } from '../src/services/quote.js';
import { normalizePackages } from '../src/services/priceSync.js';
import { offlineAnalyze } from '../src/services/ai.js';

const now = new Date('2026-12-18T10:00:00Z'); // a Friday
const items = normalizePackages({ ok: true, data: [
  { id: 'surf-relax', category: 'Surf + Stay', kind: 'per-night', name: 'SURF RELAX', rate: 55, unit: 'per night', minNights: 3, level: 'Beginner & Intermediate', strapline: 'Surf, relax and explore', includes: ['1 surf lesson per day', 'Accommodation & breakfast'] },
  { id: 'surf-intense', category: 'Surf + Stay', kind: 'per-night', name: 'SURF INTENSE', rate: 45, unit: 'per night', minNights: 3, level: 'Beginner & Intermediate', strapline: 'Make good progress quickly', includes: ['1 surf lesson per day'] },
  { id: 'surf-course-stay', category: 'Surf + Stay', kind: 'per-night', name: 'SURF COURSE', rate: 55, unit: 'per night', minNights: 3, level: 'Beginner & Intermediate', strapline: 'Learn surf theory', includes: ['2 surf lessons per day'] },
  { id: 'lesson-packs', category: 'Surf only', kind: 'per-lesson', name: 'SURF LESSONS', rate: 15, unit: 'per lesson', level: 'Beginner & Intermediate', strapline: '1, 3, 5, 7 or 10 lesson packs', includes: ['Take 1 or 2 lessons a day'] },
  { id: 'surf-course', category: 'Surf only', kind: 'per-day', name: 'SURF COURSE', rate: 40, unit: 'per day', level: 'Beginner & Intermediate', strapline: 'Two lessons a day', includes: ['One-to-one teaching'] },
  { id: 'surf-guiding', category: 'Surf only', kind: 'per-person', name: 'SURF GUIDING', rate: 30, unit: 'per person', level: 'Intermediate & Advanced', strapline: 'Half or full day', includes: ['Transport included', 'Surfboard included'] },
  { id: 'board-rental', category: 'Board rental', kind: 'per-hour', name: 'BOARD RENTAL', rate: 2, unit: 'per board, per hour', level: 'All abilities', includes: [] },
  { id: 'room-only', category: 'Room only', kind: 'on-request', name: 'ROOM', rate: 0, unit: '', level: 'Freedom Surf Villa', includes: [] },
] });
const quote = (text) => buildQuote(text, items, { now });

test('dates: single days, ranges, across months, past dates roll to next year', () => {
  const label = (s) => dateLabel(readDates(s, { now }));
  assert.equal(label('december 24'), 'Thursday 24 December');
  assert.equal(label('on the 24th of dec'), 'Thursday 24 December');
  assert.equal(label('jan 12 to 20'), '12–20 January');
  assert.equal(readDates('jan 12 to 20', { now }).nights, 8);
  assert.equal(label('12-20 january'), '12–20 January');
  assert.equal(label('28 dec - 3 jan'), '28 December – 3 January');
  assert.equal(new Date(readDates('march 1', { now }).start).getUTCFullYear(), 2027);
  assert.equal(new Date(readDates('december 10', { now }).start).getUTCFullYear(), 2027, 'already past this year');
  assert.equal(label('tomorrow'), 'Saturday 19 December');
  assert.equal(readDates('I surf every day', { now }), null);
});

test('reads level, quantities and people from the message', () => {
  const r = readRequest('I want to have 1 surf lesson december 24. im advance surfer can you give me one lesson.', { now, items });
  assert.equal(r.level, 'advanced');
  assert.equal(r.lessons, 1);
  assert.equal(r.people, 1);
  assert.equal(r.product, 'lesson');
  assert.equal(readRequest('I have never surfed before').level, 'beginner');
  assert.equal(readRequest('we surfed a few times, intermediate').level, 'intermediate');
  assert.equal(readRequest('me and my wife, 5 nights').people, 2);
  assert.equal(readRequest('we are 4 friends').people, 4);
  assert.equal(readRequest('give me your best options').people, null, 'not said: no guess');
  assert.equal(readRequest('how much is a surf lesson?').lessons, null, '"a lesson" is not a quantity');
});

test('advanced surfer asking for a lesson: guiding is recommended, lessons are explained, board rental is offered', () => {
  const q = quote('I want to have 1 surf lesson december 24. im advance surfer can you give me one lesson.');
  assert.deepEqual(q.options.map((o) => o.id), ['surf-guiding']);
  assert.match(q.text, /^Our surf lessons are made for beginner & intermediate surfers, so for an advanced surfer on Thursday 24 December we recommend Surf Guiding\./);
  assert.match(q.text, /\n\nRECOMMENDED FOR YOU \(Thursday 24 December · 1 person · advanced level\)\n- SURF GUIDING: \$30 per person\n {2}Half or full day\n {2}Transport included · Surfboard included · Level: Intermediate & Advanced\n/);
  assert.match(q.text, /\n\nALSO USEFUL\n- BOARD RENTAL: \$2 per board, per hour\n/);
  assert.match(q.text, /Please let us know the time of day you prefer, and we will confirm availability for Thursday 24 December/);
  assert.doesNotMatch(q.text, /SURF LESSONS/);
});

test('stay dates with "best price": all stays with totals, cheapest first, per person when the group size is unknown', () => {
  const q = quote('you can give me jan 12 to 20 best options and you have best prices');
  assert.deepEqual(q.options.map((o) => o.id), ['surf-intense', 'surf-relax', 'surf-course-stay']);
  assert.match(q.text, /YOUR OPTIONS \(12–20 January, 8 nights\)\n- SURF INTENSE \(best price\): \$360 per person\n {2}\$45 per night × 8 nights\n/);
  assert.match(q.text, /Please let us know how many people are joining, and we will confirm availability for 12–20 January and the final price\./);
});

test('a named package is priced on its own, with the group total', () => {
  const q = quote('How much for 2 people, surf relax, 5 nights?');
  assert.deepEqual(q.options.map((o) => o.id), ['surf-relax']);
  assert.match(q.text, /RECOMMENDED FOR YOU \(5 nights · 2 people\)\n- SURF RELAX: \$550 total\n {2}\$55 per night × 5 nights × 2 people\n/);
  // The same name twice: nights mean the stay, days mean the day course
  assert.deepEqual(quote('surf course 4 nights from 2 feb').options.map((o) => o.id), ['surf-course-stay']);
  assert.match(quote('surf course 4 nights from 2 feb').text, /2–6 February \(4 nights\)/);
  assert.deepEqual(quote('surf course for 3 days, beginner').options.map((o) => o.id), ['surf-course']);
  assert.match(quote('we are 2 beginners, 5 lessons please').text, /- SURF LESSONS: \$150 total\n {2}\$15 per lesson × 5 lessons × 2 people/);
});

test('general questions are left to the knowledge base', () => {
  for (const q of ['how much is a surf lesson?', 'What packages do you have?', 'Is the villa wifi good?', 'Where are you located?']) {
    assert.equal(quote(q), null, q);
  }
  assert.equal(buildQuote('december 24, advanced', [], { now }), null, 'no prices loaded');
});

test('offline brain: a quote reply for a detailed question; an approved example still wins for a general one', () => {
  const contact = { name: 'Macka Perera' };
  const r = offlineAnalyze({ channel: 'email', contact, text: 'I want to have 1 surf lesson december 24. im advance surfer can you give me one lesson.', prices: items, businessName: 'Acme Surf', now });
  assert.equal(r.category, 'lead');
  assert.equal(r.needs_human, true);
  assert.match(r.reason, /^Quote from live prices \(advanced surfer, Thursday 24 December/);
  assert.match(r.reply, /^Dear Macka,\n\nThank you for contacting Acme Surf\.\n\nOur surf lessons are made for/);

  const example = { example: { _id: 'x', customerMessage: 'I have never surfed before. Can I still join a lesson?', idealReply: 'Dear Guest,\n\nNo experience needed.' }, score: 1 };
  const e = offlineAnalyze({ channel: 'email', contact, text: 'I have never surfed before. Can I still join a lesson?', examples: [example], prices: items, now });
  assert.match(e.reason, /training example/);
});

test('general questions are not quotes; "in advance" is not an advanced surfer; short stays get a minimum-stay note', () => {
  assert.equal(quote('Is it possible to do 2 lessons in one day?'), null);
  assert.equal(quote('Can I stay only 2 nights with a package?'), null);
  assert.equal(quote('Hi, what do I have to bring with me tomorrow for the lesson?'), null);
  assert.equal(quote('How many lessons until I can surf by myself?'), null);
  assert.equal(quote('Do you have lesson packs? Is it cheaper if I buy 10?'), null);
  assert.equal(quote('How much to rent a board for the whole week?'), null); // board rental by the week: the team confirms
  assert.equal(readRequest('Is it necessary to reserve in advance?').level, null);
  assert.equal(readRequest('im advance surfer').level, 'advanced');
  assert.equal(readRequest('I can already surf green waves').level, 'intermediate');

  const short = quote('We want surf relax for 2 nights, how much?');
  assert.match(short.text, /Please note that the minimum stay for this package is 3 nights\./);
  assert.doesNotMatch(quote('We want surf relax for 5 nights, how much?').text, /minimum stay/);
});

test('a stay with lessons is a surf + stay package, not single lessons', () => {
  const stay = quote('Hi, we are 2 beginners and want to stay 10-17 February with lessons every day. What would it cost in total?');
  assert.match(stay.text, /\$630/, 'Surf Intense: 45 x 7 nights x 2 people');
  assert.doesNotMatch(stay.text, /SURF LESSONS/);
  // Staying somewhere else, or no stay at all: lessons
  assert.match(quote('We are staying in Mirissa 10-17 February and want 5 lessons, how much?').text, /SURF LESSONS/);
  assert.match(quote('How much are 5 lessons for 2 people?').text, /SURF LESSONS/);
});
