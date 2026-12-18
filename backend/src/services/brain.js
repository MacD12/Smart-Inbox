/**
 * The "AI brain" page numbers (pure functions, no database): what the agent knows, what is new,
 * how it grew, and which facts are still missing.
 *
 * "Knows" = switched on now. Deleted and switched-off items are not counted, also not in the past,
 * so the end of the growth line always equals the totals.
 */
const DAY = 864e5;

const short = (text, n = 160) => {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s;
};
const newestFirst = (a, b) => new Date(b.createdAt) - new Date(a.createdAt);

export function computeBrain({ knowledge = [], examples = [], days = 30, now = new Date(), timeZone = 'UTC', feedSize = 8 }) {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const dates = [];
  for (let i = days - 1; i >= 0; i -= 1) dates.push(fmt.format(new Date(now.getTime() - i * DAY)));
  // Same calendar days as the chart, so "new" always equals the sum of the daily numbers.
  const dayOf = (x) => fmt.format(new Date(x.createdAt ?? 0));
  const isNew = (x) => dayOf(x) >= dates[0];

  const facts = knowledge.filter((k) => k.active !== false);
  const lessons = examples.filter((e) => e.active !== false);
  const newFacts = facts.filter(isNew);
  const newLessons = lessons.filter(isNew);

  // ---- Topics (the brain map) ----
  const topics = new Map();
  for (const k of facts) {
    const name = k.section?.trim() || '';
    if (!topics.has(name)) topics.set(name, { name, total: 0, fresh: 0, missing: 0, items: [] });
    const topic = topics.get(name);
    const fresh = isNew(k);
    topic.total += 1;
    if (fresh) topic.fresh += 1;
    if (k.handoff) topic.missing += 1;
    topic.items.push({ id: String(k._id), title: k.title, fresh, missing: Boolean(k.handoff) });
  }
  for (const topic of topics.values()) topic.items.sort((a, b) => a.title.localeCompare(b.title));

  // ---- Growth: running totals per day ----
  const countByDay = (list) => {
    const n = {};
    for (const x of list) n[dayOf(x)] = (n[dayOf(x)] || 0) + 1;
    return n;
  };
  const factsByDay = countByDay(newFacts);
  const lessonsByDay = countByDay(newLessons);
  let knowledgeTotal = facts.length - newFacts.length;
  let trainingTotal = lessons.length - newLessons.length;
  const growth = dates.map((date) => {
    const newKnowledge = factsByDay[date] || 0;
    const newTraining = lessonsByDay[date] || 0;
    knowledgeTotal += newKnowledge;
    trainingTotal += newTraining;
    return { date, newKnowledge, newTraining, knowledge: knowledgeTotal, training: trainingTotal };
  });

  // ---- Newest things learned. Both kinds stay visible: a big knowledge import must not hide the training points. ----
  const half = Math.floor(feedSize / 2);
  const training = [...newLessons].sort(newestFirst).slice(0, Math.max(half, feedSize - newFacts.length)).map((e) => ({
    id: String(e._id), type: 'training', title: short(e.customerMessage, 110), text: short(e.idealReply),
    source: e.source || 'manual', uses: e.uses || 0, createdAt: e.createdAt,
  }));
  const added = [...newFacts].sort(newestFirst).slice(0, feedSize - training.length).map((k) => ({
    id: String(k._id), type: 'knowledge', title: k.title, topic: k.section || '', text: short(k.content), createdAt: k.createdAt,
  }));

  return {
    days,
    totals: {
      knowledge: facts.length,
      newKnowledge: newFacts.length,
      training: lessons.length,
      newTraining: newLessons.length,
      trainingUses: lessons.reduce((sum, e) => sum + (e.uses || 0), 0),
      topics: [...topics.keys()].filter(Boolean).length,
      switchedOff: knowledge.length - facts.length,
      missing: facts.filter((k) => k.handoff).length,
    },
    topics: [...topics.values()].sort((a, b) => b.total - a.total || a.name.localeCompare(b.name)),
    growth,
    learned: [...training, ...added].sort(newestFirst),
    // Questions the agent can only answer with "our team will confirm": each needs a real answer.
    missing: facts.filter((k) => k.handoff).map((k) => ({ id: String(k._id), title: k.title, topic: k.section || '' }))
      .sort((a, b) => a.topic.localeCompare(b.topic) || a.title.localeCompare(b.title)),
  };
}

/** Share of checked drafts sent as written: this period against the one before it (change in points, null = cannot compare). */
export function compareAccepted(current, previous) {
  const both = current?.acceptedRate != null && previous?.acceptedRate != null;
  return {
    rate: current?.acceptedRate ?? null,
    reviewed: current?.reviewed ?? 0,
    previousReviewed: previous?.reviewed ?? 0,
    change: both ? Math.round((current.acceptedRate - previous.acceptedRate) * 100) : null,
  };
}
