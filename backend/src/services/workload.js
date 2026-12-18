import { AI_ROUTES } from '../models/index.js';
import { dayKey } from './training.js';

/** Who answered the messages, and what did it cost? Worked out from the saved AI calls (Agent page, "Workload"). */

const MESSAGES = ['inbound', 'test']; // "Try it" and ideas cost money too, but they are not messages
const ANSWERED = ['auto_send', 'draft'];
const add = (row, c) => {
  const usd = c.costUsd ?? 0; // null = a model without a price, reported as unknown
  row.usd += usd;
  if (!MESSAGES.includes(c.source)) return;
  row[c.route] += 1;
  row.messages += 1;
  row.messageUsd += usd;
  if (c.route !== 'skipped' && ANSWERED.includes(c.decision)) row.answered += 1;
};
const empty = () => ({ ...Object.fromEntries(AI_ROUTES.map((r) => [r, 0])), messages: 0, answered: 0, usd: 0, messageUsd: 0 });
/** Messages that cost money but got no answer (spam) are part of what the answers cost. null = nothing was answered. */
const finish = ({ messageUsd, ...row }) => ({ ...row, usdPerAnswer: row.answered ? messageUsd / row.answered : null });

/** calls: AiCall records in any order. One record is one message, also when two models were asked. */
export function computeWorkload({ calls, days = 30, now = new Date(), timeZone = 'UTC' }) {
  const daily = new Map();
  for (let i = days - 1; i >= 0; i -= 1) daily.set(dayKey(new Date(now.getTime() - i * 864e5), timeZone), empty());
  const total = empty();
  let unknown = 0;
  for (const c of calls) {
    const row = daily.get(dayKey(new Date(c.createdAt), timeZone));
    if (!row) continue; // the part of the first day that is before the first full day
    add(row, c);
    add(total, c);
    if (c.costUsd === null) unknown += 1;
  }
  return { days, totals: finish(total), unknown, daily: [...daily].map(([date, row]) => ({ date, ...finish(row) })) };
}
