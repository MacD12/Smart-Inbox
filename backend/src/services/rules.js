/**
 * Decision engine: given the AI analysis + settings, decide what happens to a reply.
 * Pure functions (no DB) so they are easy to unit test.
 *
 * Returns { action: 'auto_send' | 'draft' | 'ignore' | 'away', reason }
 */

const NEVER_AUTO = ['complaint', 'payment', 'personal'];

export function isWithinBusinessHours(date, businessHours) {
  const { timezone = 'UTC', start = '09:00', end = '18:00', days = [1, 2, 3, 4, 5] } = businessHours || {};
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t)?.value;
  const dayIndex = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday'));
  const minutes = Number(get('hour')) * 60 + Number(get('minute'));
  const toMin = (s) => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
  return days.includes(dayIndex) && minutes >= toMin(start) && minutes < toMin(end);
}

/** A local answer (services/localBrain.js) follows the same rules as a Claude answer; its reason also says who answered. */
export function decide(input) {
  const decision = judge(input);
  return input.analysis.model === 'local-rules' ? { ...decision, reason: `${input.analysis.reason} ${decision.reason}` } : decision;
}

function judge({ analysis, settings, channel, contact, recentAutoReplies = 0, now = new Date() }) {
  if (analysis.category === 'spam') return { action: 'ignore', reason: 'Spam: no reply.' };

  const mode = settings.channelModes?.[channel] ?? 'draft';
  if (mode === 'off') return { action: 'ignore', reason: `Channel ${channel} is set to Off (read and tag only).` };
  if (contact?.blocked) return { action: 'ignore', reason: 'Contact is on the block list.' };

  const draft = (reason) => ({ action: 'draft', reason });

  if (!analysis.reply?.trim()) return draft('No reply text was produced.');
  if (contact?.vip) return draft('VIP contact: always reviewed by a person.');
  if (analysis.needs_human) return draft(analysis.reason || 'AI asked for a person.');
  if (NEVER_AUTO.includes(analysis.category)) return draft(`"${analysis.category}" messages are never auto-sent.`);
  if (analysis.sentiment === 'negative') return draft('Negative sentiment: a person should reply.');

  if (mode !== 'auto') return draft('Channel is in Draft and approve mode.');
  if (settings.killSwitch) return draft('Kill switch is on: all auto-sending paused.');
  if (!settings.autoSendCategories?.includes(analysis.category)) return draft(`"${analysis.category}" is not in the auto-send list.`);
  if ((analysis.confidence ?? 0) < settings.confidenceThreshold) {
    return draft(`Confidence ${Math.round(analysis.confidence * 100)}% is below the ${Math.round(settings.confidenceThreshold * 100)}% threshold.`);
  }
  if (recentAutoReplies >= settings.maxAutoRepliesPerContactPerHour) return draft('Auto-reply rate limit reached for this contact (loop protection).');

  return { action: 'auto_send', reason: `Safe "${analysis.category}" reply at ${Math.round(analysis.confidence * 100)}% confidence.` };
}

/** Outside business hours, an acknowledgement can go out even when the real reply needs a person. */
export function shouldSendAway({ settings, decision, now = new Date(), alreadySentAwayRecently = false }) {
  if (decision.action !== 'draft') return false;
  if (settings.awayEnabled === false) return false;
  if (settings.killSwitch || alreadySentAwayRecently) return false;
  return !isWithinBusinessHours(now, settings.businessHours);
}

/** WhatsApp only allows free-form replies within 24 h of the customer's last message. */
export function inWhatsAppWindow(lastInboundAt, now = new Date()) {
  return !!lastInboundAt && now - new Date(lastInboundAt) < 24 * 60 * 60 * 1000;
}
