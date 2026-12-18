import { config } from '../config.js';
import { gmailActive, gmailState, fetchNew, markHandled, explainGmailError } from '../channels/gmail.js';
import { imapActive, imapState, fetchNewImap, saveCursor, explainMailError } from '../channels/imap.js';
import { emailProvider } from '../channels/email.js';
import { processInbound } from './pipeline.js';
import { bus } from './events.js';

/**
 * Email pollers (Gmail API or IMAP). One poll at a time: a slow AI call can never cause two overlapping polls.
 * An email is marked as handled only AFTER it was processed, so a failure is retried on the next poll.
 */

let running = null;
const once = (fn) => (running ??= fn().finally(() => { running = null; }));
const notConnected = { processed: 0, skipped: 0, failed: 0, error: 'Email is not connected.' };

// ---- Gmail ----

export function pollGmailNow() {
  if (!gmailActive()) return Promise.resolve(notConnected);
  return once(pollGmail);
}

async function pollGmail() {
  gmailState.lastPollAt = new Date();
  let processed = 0;
  let skipped = 0;
  let failed = 0;
  let error = null;
  try {
    for (const mail of await fetchNew()) {
      try {
        if (mail.skip) {
          skipped += 1;
          console.log(`[gmail] not answering ${mail.input.from.email}: ${mail.skip}`);
        } else {
          await processInbound(mail.input);
          processed += 1;
        }
        await markHandled(mail.gmailId);
      } catch (err) {
        failed += 1;
        error = explainGmailError(err);
        console.error(`[gmail] could not process email ${mail.gmailId}:`, error);
      }
    }
    gmailState.lastSuccessAt = new Date();
  } catch (err) {
    error = explainGmailError(err);
    console.error('[gmail] poll failed:', error);
  }
  return finish(gmailState, 'gmail', { processed, skipped, failed, error });
}

// ---- IMAP (Spacemail, Outlook, Zoho...) ----

const imapFailures = new Map(); // uid -> failed attempts; after 3 the email is skipped so it cannot block the queue

export function pollImapNow() {
  if (!imapActive()) return Promise.resolve(notConnected);
  return once(pollImap);
}

async function pollImap() {
  imapState.lastPollAt = new Date();
  let processed = 0;
  let skipped = 0;
  let failed = 0;
  let error = null;
  try {
    const { mails, cursor } = await fetchNewImap();
    for (const mail of mails) {
      try {
        if (mail.skip) {
          skipped += 1;
          console.log(`[email] not answering ${mail.input.from.email || 'unknown sender'}: ${mail.skip}`);
        } else {
          await processInbound(mail.input);
          processed += 1;
        }
        imapFailures.delete(mail.uid);
      } catch (err) {
        failed += 1;
        error = `Could not process an email from ${mail.input.from.email}: ${err.message}`;
        console.error(`[email] ${error}`);
        const attempts = (imapFailures.get(mail.uid) ?? 0) + 1;
        imapFailures.set(mail.uid, attempts);
        if (attempts < 3) break; // keep the order: retry this one first next time
        imapFailures.delete(mail.uid);
      }
      cursor.lastUid = mail.uid;
      await saveCursor(cursor);
    }
    imapState.lastSuccessAt = new Date();
  } catch (err) {
    error = explainMailError(err, 'imap');
    console.error('[email] poll failed:', error);
  }
  return finish(imapState, 'email', { processed, skipped, failed, error });
}

function finish(state, tag, result) {
  state.lastError = result.error;
  state.processedTotal += result.processed;
  state.skippedTotal += result.skipped;
  if (result.processed || result.skipped) console.log(`[${tag}] processed ${result.processed}, skipped ${result.skipped} (newsletters / auto-replies)`);
  bus.emit('channels.updated', {});
  return result;
}

// ---- Whichever email connection is active ----

export const pollEmailNow = () => (emailProvider() === 'imap' ? pollImapNow() : pollGmailNow());

let timer = null;
export function startEmailPoller() {
  if (timer) return;
  const seconds = emailProvider() === 'imap' ? config.imap.pollSeconds : config.gmail.pollSeconds;
  const tick = () => {
    if (emailProvider() === 'imap' ? imapActive() : gmailActive()) pollEmailNow();
  };
  timer = setInterval(tick, seconds * 1000);
  tick();
}
