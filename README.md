# Smart Inbox: Email + WhatsApp auto-reply system

A full-stack sample project (**React + Node.js/Express + MongoDB + Claude AI**) that reads incoming
emails and WhatsApp messages, understands them, and either **replies automatically** or **drafts a
reply for a person to approve**.

![Smart Inbox](docs/inbox.png)

It runs **out of the box in demo mode**: with no API keys, it uses a built-in rule-based "brain" and
simulates sending, so you can try every screen before connecting Gmail, WhatsApp or Claude.

---

## Features

| Area | What it does |
| --- | --- |
| Unified inbox | Email (Gmail, or Spacemail / Outlook / any IMAP mailbox) and WhatsApp conversations in one list, with filters, search, unread and urgent markers |
| AI classification | Each message is tagged: lead, support, payment, project update, complaint, FAQ, spam, personal |
| AI draft replies | Claude writes a reply from your knowledge base, in the customer's language: any language, including Sinhala, Singlish and Tamil |
| Multi-language | Dashboard in English, සිංහල and தமிழ் (switcher on the login page and sidebar); default reply language and per-language away messages in Settings |
| Safety modes | Per channel: **Off**, **Draft & approve**, **Auto-send** |
| Guardrails | Confidence threshold, allowed auto-send categories, complaints/payments never auto-sent, VIP and block lists, kill switch, per-contact rate limit (stops bot reply loops) |
| Business hours | Away message outside hours when a person must reply |
| Human in the loop | Approve, edit or reject drafts. Edited drafts keep the original, so you can learn from changes |
| Message to task | "Our site is down" becomes a task on the Tasks board |
| Live alerts | Urgent or angry messages pop up in the dashboard in real time (Server-Sent Events) |
| Dashboard | Messages by type, auto vs human share, average first response time, activity log |
| Audit log | Every message received, reply sent and setting changed is recorded |
| Test a message | Send pretend messages through the real pipeline to see the decision and the reason |
| AI brain page | A map of what the agent knows by topic, what it learned lately, growth charts, skill by message type, and the questions that still need an answer. **Ideas:** write your own and let Claude improve it, or ask Claude for new ones, then add them to the knowledge base. **Client view:** a read-only full screen (print or PDF) that hides words copied from customers' messages |
| AI agent page | **Performance:** daily chart of what happened to the AI's replies (sent alone / sent as written / edited / rejected), acceptance rates by message type, channel and language, a confidence check, and plain-language tips. **Improve:** every edited, rejected or unsure draft side by side with the better reply, one click to teach it. It also suggests new examples from drafts you sent unchanged and lists the questions your knowledge base cannot answer. **Training examples:** the replies the agent copies, with a warning for near-duplicates, unused examples and outdated prices. **Workload:** who answered the messages each day (Claude, the stronger model, the own brain, a backup draft, or no AI at all), the cost per day and per answered message, and this month against the budget. **Own brain:** how often the free local brain agrees with Claude, per message type and language. **Try it:** ask the agent a question without saving or sending anything |
| Connections | Live status of Claude, Gmail and WhatsApp; one-click **Connect Gmail**; webhook values to copy; WhatsApp test send |

## How it works

```
Gmail (poll / push) ─┐
                     ├─> Ingest: match sender to contact ─> Claude: tag + draft reply ─> Rules engine
WhatsApp webhook ────┘                                       (reads knowledge base)          │
                                                                    ┌────────────────────────┼──────────────┐
                                                                 auto_send                 draft          ignore
                                                              (safe + confident)   (Smart Inbox: approve)  (spam / off)
                                                                                  + task / alert when needed
```

The decision rules live in one small, unit-tested file: [`backend/src/services/rules.js`](backend/src/services/rules.js).

## Project structure

```
smart-inbox/
├── backend/                    Node.js + Express + MongoDB API
│   ├── src/
│   │   ├── index.js            starts the server and the Gmail poller
│   │   ├── app.js              Express app: security, routes, SSE, serves the built frontend
│   │   ├── config.js           all settings from .env
│   │   ├── seed.js             demo knowledge base + sample conversations
│   │   ├── models/             Mongoose models: Contact, Conversation, Message, KnowledgeItem, TrainingExample, Setting, Task, AuditLog, Secret
│   │   ├── services/
│   │   │   ├── ai.js           Claude call (structured JSON output) + offline demo brain
│   │   │   ├── rules.js        auto-send / draft / ignore decision (pure functions)
│   │   │   ├── pipeline.js     the full inbound flow + WhatsApp delivery statuses
│   │   │   ├── training.js     training-example matching + AI agent performance numbers (pure functions)
│   │   │   ├── poller.js       Gmail poller (one poll at a time, label after processing)
│   │   │   └── events.js       event bus for live updates
│   │   ├── channels/
│   │   │   ├── email.js        picks the email connection: Gmail API or IMAP/SMTP
│   │   │   ├── gmail.js        Gmail API: Connect Gmail (OAuth), read new mail, skip auto-mail, threaded replies
│   │   │   ├── imap.js         any mailbox (Spacemail, Outlook...): IMAP read, SMTP send, Sent-folder copy
│   │   │   └── whatsapp.js     WhatsApp Cloud API: text + template send, webhook parsing, statuses, signature check
│   │   ├── routes/             REST endpoints
│   │   └── middleware/auth.js  admin-token auth
│   └── test/                   node:test unit + API tests
├── frontend/                   React 19 + Vite dashboard
│   └── src/pages/              Dashboard, AI brain, Inbox, Tasks, Knowledge, AI agent, Test a message, Connections, Settings
├── docs/SETUP-GUIDE.md         step-by-step: run, teach, connect Claude / Gmail / WhatsApp, go online
├── Dockerfile                  one image: builds the frontend, runs the API
├── ecosystem.config.cjs        background service (pm2)
└── docker-compose.yml          app + MongoDB
```

---

## Quick start (local)

Requirements: **Node.js 20+** and **MongoDB 7+** (local install, Docker, or a free MongoDB Atlas cluster).

```bash
# 1. Install
npm run install:all

# 2. Configure
cp backend/.env.example backend/.env
#    edit backend/.env: set ADMIN_TOKEN, and MONGODB_URI if Mongo is not on localhost

# 3. Load demo data (knowledge base + 7 sample conversations). WIPES the database first.
npm run seed

# 4. Run (two terminals)
npm run dev:backend    # API on http://localhost:4000
npm run dev:frontend   # dashboard on http://localhost:5173
```

Open http://localhost:5173 and sign in with your `ADMIN_TOKEN`.

### With Docker

```bash
cp backend/.env.example backend/.env   # set ADMIN_TOKEN
docker compose up --build
docker compose exec app node src/seed.js --reset   # optional demo data
```

`.dockerignore` keeps `backend/.env`, `node_modules` and `.git` out of the image, so your keys are never part of it.
Docker Compose hands `backend/.env` to the app when it starts.

Open http://localhost:4000.

### Run it as a background service (Windows, pm2)

[pm2](https://pm2.keymetrics.io) keeps one copy running, starts it again after a crash, and needs no open window. The service
runs the API, reads the mailbox and serves the dashboard, all on http://localhost:4000. The database is the one in `MONGODB_URI` (MongoDB
on this computer, or MongoDB Atlas). When the database cannot be reached, the server waits and tries again every few seconds.

```powershell
npm install -g pm2
npm run build                          # the dashboard
pm2 start ecosystem.config.cjs         # in the main folder
```

| What | Command |
|---|---|
| Is it running? | `pm2 list` (status "online") |
| Logs, live | `pm2 logs smart-inbox` (stop looking with Ctrl+C; the service goes on) |
| After a change in `backend/.env` | `pm2 restart smart-inbox` |
| After new code | `npm run service:update` |
| Stop / start | `pm2 stop smart-inbox` / `pm2 start smart-inbox` |

**Public address for WhatsApp.** When `cloudflared.exe` is in `..\tools\cloudflared` (or `CLOUDFLARED_PATH` says where it is),
`pm2 start ecosystem.config.cjs` also starts `smart-inbox-tunnel`. It is a quick tunnel: **every restart gives a new address.**
`npm run tunnel:address` shows the current one and says if `PUBLIC_URL` is out of date. Then change `PUBLIC_URL`, run
`pm2 restart smart-inbox`, and change the Callback URL in Meta. The tunnel makes the whole app public, not only the webhook: keep
`ADMIN_TOKEN` long and secret, and set `WHATSAPP_APP_SECRET` first. `/privacy` and `/data-deletion` open without a login
(text: `backend/src/routes/publicPages.js`).

To start it with the computer, before anybody signs in, run this once in PowerShell **as administrator**, in the main folder and
with your own Windows user. It makes one task in the Windows Task Scheduler, where you can also see and delete it:

```powershell
$run  = New-ScheduledTaskAction -Execute (Get-Command node.exe).Source -Argument "`"$env:APPDATA\npm\node_modules\pm2\bin\pm2`" start ecosystem.config.cjs" -WorkingDirectory $PWD.Path
$user = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType S4U -RunLevel Limited
$set  = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask 'Smart Inbox' -Action $run -Trigger (New-ScheduledTaskTrigger -AtStartup) -Principal $user -Settings $set
```

Every copy reads the mailbox, so only one may run. The port is the lock: a second copy says that Smart Inbox is already running
and stops. `npm run dev:backend` looks first (`backend/src/dev-check.js`) and starts nothing while the service runs. To work on the
server code, use `pm2 stop smart-inbox` first.

### Tests

```bash
npm test                                                     # unit tests (no database needed)
MONGODB_URI_TEST=mongodb://localhost:27017/si-test npm test  # + end-to-end API tests
```

---

## Connecting the real services

### 1. Claude (the AI)

1. Create an API key in the Claude Console (https://platform.claude.com).
2. In `backend/.env` set `ANTHROPIC_API_KEY=...`. The models are already chosen (see below).
3. Restart the server. Settings will show **AI: Claude**.

One Claude call does both the tagging and the reply, using **structured outputs** (a JSON schema), so the
response is always valid JSON. The knowledge base sits in a cached system prompt, so repeated messages cost less.
If Claude is unreachable, rate-limited, or declines a message, the message is safely routed to a person instead of
being auto-sent.

**Messages that need no AI.** A blocked contact, a channel set to Off, and a short "ok, thanks" after our own reply are
handled without any call (`backend/src/services/skip.js`). WhatsApp messages that come quickly after each other are answered
together: `whatsappDebounceSeconds` (**Settings**, default 20, 0 = off) is how long the agent waits after the last one.

**Two models.** `CLAUDE_MODEL` (default `claude-haiku-5-5`, fast and cheap) answers every message.
`CLAUDE_MODEL_ESCALATE` (default `claude-sonnet-5-5`, stronger) answers once more when the first answer is a
complaint or its confidence is below `escalateBelowConfidence` (**Settings**, default 60%). Messages with a price quote go straight to it.
Leave `CLAUDE_MODEL_ESCALATE=` empty to use one model only. If you set another `CLAUDE_MODEL`, there is no second
model unless you name one. `CLAUDE_MAX_TOKENS` (default 1200) is the longest answer of these two models.

**Prompt cache.** The knowledge base is the first, cached part of every request and is identical from call to call.
`cacheTtl` (**Settings → AI cost**, default 1 hour) says how long Claude keeps it. The second model is asked rarely, so
its cache has its own switch, `cacheEscalateModel`, which is off by default. **AI agent → Performance → Prompt cache**
shows the share read from the cache per day and, for each model, whether the cache pays for itself.

**AI budget.** `dailyAiBudgetUsd` (default 3) and `monthlyAiBudgetUsd` (default 50) in **Settings → AI cost** count every
Claude call in the business time zone. From 80% the second model is paused; at 100% Claude is not asked, the local brain
writes drafts for a person to send, and a red banner says why. The same happens when the key is not accepted, the credit
is used up or the account's spending limit is reached; then one message every 15 minutes tries Claude again. Calls that
are already running when a budget is reached still finish, so it can be passed by a few cents. At most 3 calls run at the
same time (`backend/src/services/claudeGate.js`).

**Own brain (free answers).** `localAnswering` (**Settings → Own brain**) has three values. `shadow` (default): Claude
answers every message, and the local brain only works out its own answer to compare the two; no text is stored, only whether
they agreed. `on`: the local brain may answer without Claude when the message type and language are **Ready** (at least 30
real messages in 90 days and at least 95% agreement), ticked by you (`localRows`), and the message is spam or matches a
training example by at least `localExampleThreshold` (default 0.8). It never answers complaints, payments, quotes, unhappy
customers, facts a person must confirm, or languages other than English, Sinhala and Tamil, and its replies follow the same
auto-send rules as Claude's. `off`: only Claude. The rules are in `backend/src/services/localBrain.js`.

**How the agent decided.** Every message keeps a record of its steps (`AiCall.trace`, `backend/src/services/decision.js`): where
it went, the own brain's whole checklist, and which facts and lessons the reply looks built on. It holds ids, numbers and
short codes, never message text; `GET /api/agent/decision/:messageId` looks the texts up. Which facts Claude used is a guess
from shared words, so it can be empty for a reply in another language than the knowledge base.
**How it decided** (on every message in the Inbox, and on the result of Test a message and Try it) shows this record, says what
would let the own brain answer alone, and teaches it: Save as lesson, Add missing fact. Only the Inbox can send from there.

### 2. Gmail and 3. WhatsApp

**Follow the step-by-step guide: [docs/SETUP-GUIDE.md](docs/SETUP-GUIDE.md)** (Gmail = Part 4, WhatsApp = Part 5).
In short:

- **Gmail:** create a Google Cloud OAuth client (Web application, redirect URI
  `http://localhost:4000/api/gmail/oauth/callback`), put `GMAIL_CLIENT_ID` / `GMAIL_CLIENT_SECRET` in
  `backend/.env`, restart, then click **Connect Gmail** on the dashboard's **Connections** page. The login is
  saved in MongoDB (no copy-pasting tokens). New Primary-inbox mail is read every `GMAIL_POLL_SECONDS`,
  labelled `SmartInbox` after processing (read/unread state untouched), and replies go into the same
  thread. Newsletters, auto-replies and no-reply senders are never answered (no mail loops).
- **Spacemail, Outlook, Zoho or any other mailbox (IMAP/SMTP):** fill in `EMAIL_ADDRESS` and `EMAIL_PASSWORD`
  (and `IMAP_HOST` / `SMTP_HOST` if not Spacemail) in `backend/.env`, restart. It is used instead of Gmail as soon
  as these are set (`EMAIL_PROVIDER` forces one). Mail is read from the Inbox with IMAP (read/unread state
  untouched, only mail that arrives after the first connection), replies go out by SMTP in the same thread and
  are copied to the Sent folder. Guide Part 4B.
- **WhatsApp (official Cloud API):** put `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` and
  `WHATSAPP_APP_SECRET` in `backend/.env`, set `PUBLIC_URL` to a public HTTPS address (a tunnel for testing),
  restart, then paste the Callback URL and Verify token shown on **Connections** into Meta's webhook settings
  and subscribe to `messages`. **Send test** on the Connections page checks sending end to end.
  Delivery ticks (sent / delivered / read) and failures with Meta's reason appear in the Inbox. Reactions are
  ignored; voice notes, images, locations and contact cards always go to a person. After 24 hours, the Inbox
  offers **Send template** (`WHATSAPP_TEMPLATE_NAME`).

Notes:
- Meta's pricing changes from time to time: check Meta's WhatsApp pricing page before going live.
- Meta does not allow general-purpose AI chatbots on WhatsApp. Keep the bot focused on your own
  business, as this project does.
- Unofficial "WhatsApp Web" / QR-code bots are not used here: they disconnect often and can get the
  number banned.

---

## Languages

**Customer replies.** The AI detects the language of each message and replies in it. With Claude this works
for any language, and knowledge-base facts are translated (prices, dates and links are kept as written).
In Settings → Languages you choose the **default reply language** (used when the language can't be detected)
and can add **translated away messages** per language. The offline demo brain detects many languages but
only has reply templates for English, Sinhala, Singlish and Tamil; other languages get the default language.

**Dashboard.** Translations live in `frontend/src/i18n/` (`en.js`, `si.js`, `ta.js`). To add a language:
copy `en.js` to e.g. `de.js`, translate the values (keep `{placeholders}` as they are), then import it and add it to
`LOCALES` in `frontend/src/i18n/index.jsx`. Missing keys fall back to English. Dates and times are formatted
automatically for the chosen language, and right-to-left languages (Arabic, Hebrew, Persian, Urdu) switch the page direction.

## API overview

All `/api/*` routes (except webhooks, health and the Gmail OAuth callback) need the header
`x-admin-token: <ADMIN_TOKEN>`.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/conversations?status=&channel=&category=&q=&page=` | List conversations |
| GET | `/api/conversations/:id` | Conversation with all messages (marks it read) |
| POST | `/api/conversations/:id/messages/:messageId/approve` | Send a draft, optionally edited (`{ body }`) |
| POST | `/api/conversations/:id/messages/:messageId/reject` | Reject a draft |
| POST | `/api/conversations/:id/reply` | Send a manual reply (`{ body }`) |
| PATCH | `/api/conversations/:id` | Change status / assignee / category |
| GET/POST/PUT/DELETE | `/api/knowledge` | Knowledge base CRUD |
| GET/PUT | `/api/settings` | Modes, thresholds, hours, kill switch |
| GET/PATCH | `/api/tasks` | Tasks created from messages |
| GET | `/api/stats` | Dashboard numbers |
| POST | `/api/simulate` | Inject a test message (`{ channel, name, email or phone, subject, text }`) |
| GET | `/api/events?token=` | Live updates (Server-Sent Events) |
| POST | `/api/conversations/:id/whatsapp-template` | Send the approved template (WhatsApp, after 24 h) |
| GET | `/api/brain?days=7\|30\|90` | AI brain numbers: topics, growth, newest items, missing facts |
| GET, POST | `/api/brain/ideas` | List ideas / save your own |
| POST | `/api/brain/ideas/ask` | Claude improves `idea`, or suggests new ideas when it is empty (uses Claude credit) |
| PATCH, DELETE | `/api/brain/ideas/:id` | Change the status (`new`, `planned`, `done`) / delete |
| GET | `/api/agent/performance?days=7\|30\|90` | AI agent numbers: rates, daily chart, confidence check, breakdowns, tips |
| GET | `/api/agent/workload?days=7\|30\|90` | Messages per day by who answered, cost per day and per answer, budget |
| GET | `/api/agent/review?type=edited\|rejected\|lowconf` | Drafts to learn from |
| GET | `/api/agent/decision/:messageId` | How the agent decided: every step, the own brain's checklist, facts and lessons used, the reply |
| GET | `/api/agent/readiness` | How often the local brain agrees with Claude, per message type and language |
| GET | `/api/agent/suggested` | Unchanged Claude drafts as suggested training examples |
| GET | `/api/agent/gaps` | Questions the knowledge base cannot answer, grouped |
| POST | `/api/agent/gaps/close` | Close questions `{ ids, status: "added" \| "dismissed" }` |
| POST | `/api/agent/review/:messageId` | Mark a draft `{ status: "learned" \| "dismissed" }` |
| GET/POST/PATCH/DELETE | `/api/agent/examples` | Training examples (`POST { messageId }` teaches from a draft) |
| POST | `/api/agent/try` | Ask the agent `{ text, channel }`: nothing is saved or sent |
| GET | `/api/channels` | Live status of Claude, Gmail and WhatsApp (Connections page) |
| POST | `/api/channels/gmail/connect` | Returns the Google sign-in URL for "Connect Gmail" |
| POST | `/api/channels/gmail/poll` | Check for new email now |
| POST | `/api/channels/gmail/disconnect` | Forget the saved Gmail login |
| POST | `/api/channels/imap/poll` | Check for new email now (IMAP) |
| POST | `/api/channels/imap/test` | Send a test email by SMTP to `{ to }` |
| POST | `/api/channels/whatsapp/test` | Send the template to `{ phone }` to test sending |
| GET/POST | `/api/webhooks/whatsapp` | Meta webhook (verify + receive messages and delivery statuses) |
| GET | `/api/gmail/oauth/callback` | Google redirect after "Connect Gmail" (public, protected by a one-time `state`) |

## Going to production: checklist

- [ ] Replace the shared admin token with real user accounts (JWT or your SSO) and roles
- [ ] Run behind HTTPS; set `CLIENT_ORIGIN` to your real domain
- [ ] Use MongoDB Atlas or a replica set with backups
- [ ] Move inbound processing to a job queue (BullMQ + Redis) so webhook bursts never drop messages
- [ ] Gmail push notifications instead of polling
- [ ] Monitoring and alerts for failed sends (failures are already shown in the Inbox and on the Connections page)
- [ ] Start every channel in **Draft & approve**, and switch on **Auto-send** for FAQs only after a few weeks of good drafts

## Ideas for the next phases

- Voice notes: transcribe WhatsApp audio and reply to it
- Lead capture into your CRM / sales pipeline with follow-up reminders (2, 5, 10 days)
- Meeting booking from Google Calendar free slots
- Live data answers: "what is my project status?" and "how much do I owe?" from your project and invoice systems
- Learn from edits: feed approved/edited replies back as examples
- Multiple inboxes and WhatsApp numbers per client (sell it as a service)
