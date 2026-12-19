# Smart Inbox: complete setup and operation guide

This guide takes you from "running on my computer" to a **real Email + WhatsApp agent** that reads
customer messages, writes replies with AI, and sends them (automatically, or after you approve).

Follow the parts in order. Each part ends with a **✅ Check** so you know it worked before moving on.

| Part | What you do | Time |
| --- | --- | --- |
| [0](#part-0-how-the-system-works) | Understand how it works | 5 min |
| [1](#part-1-run-it-on-your-computer) | Run it on your computer | 15 min |
| [2](#part-2-teach-the-agent) | Teach the agent about your business | 30 min |
| [3](#part-3-connect-claude-the-ai) | Connect Claude (the AI) | 5 min |
| [4](#part-4-connect-gmail) | Connect Gmail / Google Workspace | 20 min |
| [4B](#part-4b-connect-spacemail-or-any-other-mailbox-imapsmtp) | **or** connect Spacemail / Outlook / any other mailbox | 5 min |
| [5](#part-5-connect-whatsapp) | Connect WhatsApp | 45 min |
| [6](#part-6-daily-operation) | Daily operation | – |
| [6B](#part-6b-track-and-train-the-agent-ai-agent-page) | Track and train the agent (AI agent page) | 15 min / week |
| [7](#part-7-put-it-online-247) | Put it online 24/7 | 1–2 h |
| [8](#part-8-troubleshooting) | Troubleshooting | – |

> **Golden rule:** every time you change `backend/.env`, **restart the server**
> (click in its terminal, press `Ctrl+C`, then run `npm run dev` again).
> The server only reads `.env` when it starts.

---

## Part 0: How the system works

```
Customer email ──> Gmail/Spacemail ──(every 60 s)─┐
                                                  ├──> Smart Inbox server ──> AI (Claude) reads it,
Customer WhatsApp ──> Meta ──(webhook, instant)───┘                            tags it, writes a reply
                                                                                       │
                                                       Rules decide (Settings page) ───┤
                       ┌───────────────────────────────┬───────────────────────────────┘
                  Auto-send                     Draft & approve                     Ignore
          (safe FAQ, AI is confident)     (you approve in Smart Inbox)          (spam, or channel Off)
```

The system has three parts that must all be running:

| Part | What it is | Address |
| --- | --- | --- |
| **MongoDB** | The database (messages, contacts, settings, email login state) | `mongodb://localhost:27017` |
| **Backend**, also called "the server" (`backend/`) | The agent: talks to your mailbox, WhatsApp and Claude | `http://localhost:4000` |
| **Frontend**, also called "the dashboard" (`frontend/`) | The website you use | `http://localhost:5173` |

**Simulated vs connected.** Until a channel is connected, the agent still works, but replies are
**only simulated**: nothing really leaves the computer, and the reply shows
"(simulated: channel not connected)". The **Connections** page in the dashboard shows what is
connected right now.

**Safety.** By default every channel is in **Draft & approve** mode: the AI writes, **you** press
Send. Complaints, payments and personal messages are never sent automatically, whatever the settings.
Voice notes, images and email attachments always go to a person, because the AI cannot see them.

---

## Part 1: Run it on your computer

**You need:** [Node.js 20 or newer](https://nodejs.org) and MongoDB, either
[MongoDB Community Server](https://www.mongodb.com/try/download/community) installed on your computer,
or Docker (`docker compose up -d mongo`).

1. Open a terminal in the project folder (`smart-inbox`) and install everything:
   ```bash
   npm run install:all
   ```
2. Create your settings file (skip this if `backend/.env` already exists):
   ```bash
   cp backend/.env.example backend/.env
   ```
3. Open `backend/.env` and set `ADMIN_TOKEN` to a long random password. This is the dashboard
   password. Never share it, and never commit `.env` to git.
4. Optional: load demo data to play with.
   **Warning:** this deletes everything in the database first, including a connected Gmail login.
   ```bash
   npm run seed
   ```
5. Start the server (terminal 1) and the dashboard (terminal 2):
   ```bash
   npm run dev:backend
   npm run dev:frontend
   ```
6. Open **http://localhost:5173** and sign in with your `ADMIN_TOKEN`.

**✅ Check:** the server terminal shows `MongoDB connected` and `Smart Inbox API on http://localhost:4000`.
In the dashboard, the **Test a message** page answers a sample message.

---

## Part 2: Teach the agent

The agent only knows what you tell it. Do this before connecting real customers.

1. **Knowledge base** (sidebar → Knowledge base). Add one item per topic, written as plain facts:
   prices, opening hours, delivery times, payment methods, refund rules, address, contact numbers.
   Short, exact items work best ("Delivery in Colombo: 1–2 working days, Rs. 350").
   Write them in English: the AI translates them into the customer's language.
   - **One question per item works best.** Use the customer's question as the title ("Is there Wi-Fi?"),
     the answer as the content, and add the words customers use as tags ("wifi, internet, remote work").
     Give each item a **Section** ("Prices and packages") so the list can be filtered, and use the
     search box to find an item. Tick **A team member confirms this answer** on items that only say
     "our team will confirm" (deposits, cancellation, discounts): replies that use them always wait for
     a person, even when auto-send is on. Old items you no longer want: untick **Active** instead of
     deleting them.
   - **How the agent picks an answer without Claude.** It scores every item against the message
     (tags count most, then the title, then the text) and checks how much of the question the best item
     covers. A word that is in no item at all ("pool", "drone") counts against it. If the item covers
     most of the question, the reply uses it; if only part, the draft is marked **Best guess … please
     check**; if almost nothing, the draft just says a team member will reply. When a question gets the
     wrong item, add the customer's words as tags on the right item and test it on the **Test a
     message** page. With Claude connected (Part 3), the agent reads the whole knowledge base and
     understands any wording.
   - **Import a knowledge file.** `npm run import:knowledge -- data/the-surfer-knowledge.json` (in the
     `backend` folder) adds the facts of that file and its list of website conflicts, which you then see on
     the Knowledge page. It can run again: facts that are already there keep your changes.
   - **Live prices (optional).** If your booking system publishes its packages as JSON, set
     `PRICES_URL` in `backend/.env` (with `PRICES_CURRENCY` and `PRICES_SYNC_MINUTES`, default 30).
     The server reads the list on startup and then every 30 minutes, and builds the item
     **"All packages and prices (overview)"**, which answers questions like "send me all your packages"
     or "what do you offer?". Its text is rebuilt on every sync (you can change its tags or switch it off).
     In any other item or training reply, write a price as a code instead of a number:
     `{{price:surf-relax}}` becomes "$55 per night", `{{rate:surf-relax}}` becomes "$55", and
     `{{rate:surf-relax*10}}` becomes "$550". The **Live prices** card on the Knowledge base page lists
     every code (click one to put it into the item you are writing) and has a **Sync now** button.
     A price then changes in one place, the booking system, and every reply follows it. If the booking
     system cannot be reached, the agent keeps using the last prices it read.
   - **Quotes.** With live prices on, a booking question that asks for a price or a booking and gives
     details (a date, a number of nights, lessons or people, the surfer's level, a package name or
     "best price") gets a short quote instead of a general answer. A general question that only mentions
     a number ("Can I do 2 lessons a day?") is answered from the knowledge base. A quote shows only the packages that fit, with the total worked out
     (for example "$55 per night × 5 nights × 2 people = $550"). If the customer asks for something not
     made for their level (an advanced surfer asking for a beginner lesson), the reply says so and
     recommends what fits. General questions ("how much is a lesson?") still use your approved
     examples and knowledge items. Quotes are written for English and Singlish messages; every quote is
     a draft for you to check, because availability is not known to the agent.
2. **Settings** (sidebar → Settings):
   - **Mode per channel:** keep **Draft & approve** for now.
   - **Business hours** and **away message**, plus Sinhala and Tamil translations of the away message. The away message is sent automatically outside business hours; untick **Send an away message outside business hours** if you never want it sent.
   - **Email signature and branding**: business name, logo, colours, sign-off and contact details. Every email reply is sent in this branded layout (HTML plus a plain-text copy), whoever wrote it. The preview shows exactly what customers will see. The reply text in the Inbox stays plain; the signature is added when the email is sent.
     Price lists are laid out as package cards: a line in CAPITALS is a section heading, `- NAME: $55 per night`
     is a package with a price badge, and indented lines under it are its description and its features
     (separated by ` · `), shown as a ✓ list. Set **Booking page** to add a "View packages and book online"
     button to every email that quotes prices.
   - **Reply tone**, for example: "Friendly, short and professional. Sign as the Sanity Fix team."
   - Press **Save settings**.
3. **Test a message** page: try 10–20 real questions your customers ask. Read the reply and the
   "Why" line. If a reply is wrong, add or fix a knowledge base item and test again.

**✅ Check:** typical questions get correct answers in the Test page.

---

## Part 3: Connect Claude (the AI)

Without Claude, the agent uses a simple **offline demo brain** (keyword rules, English/Sinhala/Tamil
templates only). With Claude it understands any message, in any language.

1. Go to **https://platform.claude.com**, sign in and add credit under **Billing** (set a monthly limit there too).
2. Open **API keys** → **Create key** → **Somewhere else**, name it `Smart Inbox` and copy the key. It is shown
   only once. **Note the expiry date:** the key stops working on that day, so put a reminder in your calendar.
3. In `backend/.env` set `ANTHROPIC_API_KEY=sk-ant-...` (the key you copied). Never share it or send a
   screenshot of it.
4. Restart the server.

**✅ Check:** dashboard → **Connections** → "AI brain" says **Connected** and names the Claude model. The page
really checks the key: it says **Problem**, with the reason, when the key has expired or the credit is used up.

**Messages that cost nothing.** Some messages never go to Claude: from a blocked contact, on a channel set to **Off**, and a
short "ok, thanks" after your own reply. And when a customer sends several short WhatsApp messages, they are answered in one go:

| Setting | Default | What it does |
|---|---|---|
| WhatsApp: wait for more messages (seconds) | 20 | Waits until the customer stops writing, then answers everything in one reply. 0 = answer each message at once |

Email and the **Test a message** page never wait.

**Which model answers?** Two lines in `backend/.env` decide it (restart the server after a change):

| Setting | Default | What it does |
|---|---|---|
| `CLAUDE_MODEL` | `claude-haiku-5-5` | Answers every message. Fast and cheap |
| `CLAUDE_MODEL_ESCALATE` | `claude-sonnet-5-5` | Stronger. Used for complaints, price quotes and unsure answers. Empty = never |
| `CLAUDE_MAX_TOKENS` | `1200` | Longest answer of these two models. Raise it to `4000` if a draft says "too long and was cut off" |

"Unsure" means a confidence below 60%. Change it on the **Settings** page: a higher value uses the stronger model
more often and costs more. With another `CLAUDE_MODEL` (for example Opus), there is no second model unless you name one.

**Prompt cache.** Claude reads your knowledge base for every message. What it reads from its cache costs 10 to 20 times
less. Two settings in **Settings → AI cost** decide how it is used:

| Setting | Default | What it does |
|---|---|---|
| Keep the knowledge base in Claude's cache for | 1 hour | 1 hour is better when a few messages come each hour, 5 minutes when they come all the time |
| Also use the cache for the stronger model | Off | Switch it on only when **AI agent → Performance → Prompt cache** says it saves money |

**AI budget** (**Settings → AI cost**):

| Setting | Default | What it does |
|---|---|---|
| AI budget per day | $3 | Counts from midnight in your business time zone |
| AI budget per month | $50 | Counts from the 1st of the month |

- **From 80%** you get an alert, and the stronger model is paused.
- **At 100%** Claude is not asked any more. A simple local brain writes drafts, nothing it writes is sent automatically,
  and a red banner stays until the next day or month, or until you raise the budget.
- The same happens when the key is not accepted, the credit is used up, or your Claude account reaches its spending limit.
  The banner shows the reason. After you fix it, the first message after the time in the banner tries Claude again;
  restarting the server tries again at once.
- The costs are worked out from the prices in `backend/src/config.js`. For a limit that does not depend on this app, also set
  a spend limit on platform.claude.com.

**Own brain** (**Settings → Own brain**): the system also has a simple brain of its own, which costs nothing.

| Setting | Default | What it does |
|---|---|---|
| Off / Only compare / May answer | Only compare | *Only compare*: Claude answers everything, and the own brain just practises |
| May answer these without Claude | nothing ticked | Only message types that are **Ready** can be ticked |
| How alike a training example must be | 80% | Higher = safer, but more messages go to Claude |

How to use it:
1. Leave it on **Only compare** for a few weeks, and keep teaching the agent (Part 6B).
2. Open **AI agent → Performance → Own brain**. A row is **Ready** after 30 real messages with at least 95% agreement.
3. Set **May answer**, tick the Ready rows you trust, and save. Start with Spam or FAQ.

Complaints, payments, price quotes, unhappy customers, facts a person must confirm, and other languages than English,
Sinhala and Tamil always go to Claude. Your auto-send rules stay the same: in **Draft** mode the own brain also writes only
drafts. Such a reply says "Answered locally: …" under **Why**. When a row stops being Ready, Claude answers it again by itself.

**If Claude stops answering** (expired key, no credit, no internet), no message is lost: the simple backup brain
writes the draft, and that draft always waits for a person, even on a channel that sends automatically.

**To change the key:** create a new one, replace it in `backend/.env`, restart, check Connections, and only then
delete the old key on platform.claude.com.

---

## Part 4: Connect Gmail

> **Your email is not Gmail (for example Spacemail)?** Skip Part 4 and do [Part 4B](#part-4b-connect-spacemail-or-any-other-mailbox-imapsmtp).

You will create a small "app" in Google Cloud that lets Smart Inbox read and send mail **for your
own mailbox**. It is free.

### 4.1 Create the Google Cloud project

1. Open **https://console.cloud.google.com** and sign in with the Google account of the mailbox
   you want the agent to answer (or an admin of your Google Workspace).
2. At the top, click the project picker → **New project** → name it `Smart Inbox` → **Create**.
   Make sure the new project is selected.
3. Menu ☰ → **APIs & Services** → **Library** → search **Gmail API** → open it → **Enable**.

### 4.2 Set up the consent screen

Menu ☰ → **APIs & Services** → **OAuth consent screen** (on newer consoles this is called
**Google Auth Platform**). Click **Get started** if asked.

1. **App information:** app name `Smart Inbox`, support email = your email.
2. **Audience:**
   - Google Workspace (company) account: choose **Internal**. Best choice: no extra steps, and the
     login never expires.
   - Normal `@gmail.com` account: choose **External**. Then open **Audience → Test users → Add users**
     and add the Gmail address you will connect. (Without this, Google says "Access blocked".)
3. **Contact information:** your email → **Create**.

> **Important for External (`@gmail.com`) apps:** while the app is in **Testing**, Google ends the
> login after **7 days**. The Connections page will then show an error. Click **Connect again**.
> To stop this, open **Audience** and click **Publish app**. Gmail is a "restricted" permission, so
> Google shows an "unverified app" warning on the sign-in screen. For your own mailbox you can
> continue past it (see step 4.4). If Google does not let you publish, stay in Testing and reconnect
> once a week.

### 4.3 Create the OAuth client (the keys)

1. **APIs & Services** → **Credentials** (or **Google Auth Platform → Clients**) →
   **Create credentials / Create client** → **OAuth client ID**.
2. **Application type:** **Web application**. Name: `Smart Inbox server`.
3. **Authorized redirect URIs** → **Add URI** → paste **exactly**:
   ```
   http://localhost:4000/api/gmail/oauth/callback
   ```
   (The Connections page shows this value with a Copy button. When you move online in Part 7,
   add your online address here too.)
4. Click **Create**. Copy the **Client ID** and **Client secret**.
5. In `backend/.env`:
   ```
   GMAIL_CLIENT_ID=123456-abc.apps.googleusercontent.com
   GMAIL_CLIENT_SECRET=GOCSPX-...
   ```
6. Restart the server.

### 4.4 Connect from the dashboard

1. Dashboard → **Connections** → Gmail now says **Ready to connect** → click **Connect Gmail**.
2. A Google tab opens. Choose the mailbox account.
3. If you see "Google hasn't verified this app": click **Advanced** → **Go to Smart Inbox (unsafe)**.
   This is normal: it is your own app.
4. Tick the box that allows reading, sending and managing your Gmail → **Continue**.
5. You see **✅ Gmail connected**. Close that tab.

### 4.5 Test it

1. From a **different** email account (not the connected one, because mail you send yourself is
   ignored), send the connected address an email: *"What are your opening hours?"*
2. Within a minute it appears in **Smart Inbox** with an AI draft.
   (Or click **Check for new email now** on the Connections page.)
3. Approve the draft. The reply arrives in the same email thread on the other account.

**✅ Check:** Connections → Gmail says **Connected as your@address**, and the test reply arrived.

**What the agent does in your Gmail:**
- It reads only new mail in the **Primary** inbox that arrived **after you connected**.
  Promotions, Social and Forums tabs are skipped.
- Each handled email gets the label **SmartInbox**. Your read/unread state is **not** changed.
- Newsletters, "out of office" auto-replies and `no-reply@` senders are labelled but **never answered**,
  so two robots can never email each other forever.

---

## Part 4B: Connect Spacemail or any other mailbox (IMAP/SMTP)

Use this for **Spacemail** (Spaceship), Outlook / Microsoft 365, Zoho, cPanel hosting email, or
any mailbox you can open in an email app. The agent logs in like an email app does:
**IMAP** to read, **SMTP** to send. No Google or Microsoft developer setup is needed.

### 4B.1 Check your mailbox details

For **Spacemail** these are already filled in `backend/.env`:

| Setting | Spacemail value |
| --- | --- |
| Incoming server (IMAP) | `mail.spacemail.com`, port **993**, SSL |
| Outgoing server (SMTP) | `mail.spacemail.com`, port **465**, SSL |
| Username | your **full email address** (for example `hello@yourdomain.com`) |
| Password | your **mailbox password** |

First check that you can sign in at the Spacemail webmail with that address and password.
If you forgot the password, reset it in your Spaceship account under **Spacemail → Manage**.

### 4B.2 Fill in `backend/.env`

```
EMAIL_ADDRESS=hello@yourdomain.com
EMAIL_PASSWORD=your-mailbox-password
EMAIL_FROM_NAME=Sanity Fix
```

`EMAIL_FROM_NAME` is the name customers see in the "From" field.
Leave the `IMAP_...` and `SMTP_...` lines as they are for Spacemail.

Save the file and **restart the server**. The server terminal now says
`Email: IMAP/SMTP connected (hello@yourdomain.com)`.

> As soon as `EMAIL_ADDRESS` and `EMAIL_PASSWORD` are filled in, the agent uses this mailbox
> instead of Gmail. To force one, set `EMAIL_PROVIDER=imap` or `EMAIL_PROVIDER=gmail`.

### 4B.3 Check the connection

1. Dashboard → **Connections**. The card **Email (IMAP / SMTP)** says **Connected as hello@yourdomain.com**.
   If it says **Problem**, the message tells you what is wrong (password, server name or port).
2. Under **Send a test email**, enter another address you own (for example your personal Gmail)
   → **Send test email**. The test email arrives there. This proves sending works.

### 4B.4 Test the agent

1. From a **different** email account, send your business address: *"What are your opening hours?"*
   (Mail sent from the business address itself is ignored.)
2. Within a minute it appears in **Smart Inbox** with an AI draft. (Or click **Check for new email now**.)
3. Approve it. The reply arrives in the same email thread, and a copy is saved in the
   **Sent** folder of your Spacemail.

**✅ Check:** Connections shows **Connected**, the test email arrived, and the customer reply arrived.

**What the agent does in your mailbox:**
- It reads only mail that arrives in the **Inbox** **after** the first connection. Old mail is never answered.
- Your read/unread state is **not** changed.
- Newsletters, "out of office" auto-replies and `no-reply@` senders are never answered.
- If you see every reply **twice** in the Sent folder, set `IMAP_SAVE_SENT=false` and restart.

**Other providers:** change these lines in `backend/.env` to the values your provider gives for
"IMAP" and "SMTP" (search "<provider> IMAP SMTP settings"):

```
IMAP_HOST=...   IMAP_PORT=993   IMAP_SECURE=true
SMTP_HOST=...   SMTP_PORT=465   SMTP_SECURE=true
```

Ports **993** and **465** need `SECURE=true`. Ports **143** and **587** need `SECURE=false`.
Some providers (Outlook.com, Zoho with two-step login, Yahoo) require an **app password**
instead of your normal password: create one in that provider's security settings.

---

## Part 5: Connect WhatsApp

This uses the **official WhatsApp Business Cloud API** from Meta. Unofficial "scan a QR code" bots
are not used: they disconnect, and they can get your number banned.

### 5.1 What you need

- A Facebook account and a **Meta Business portfolio** (https://business.facebook.com).
- For testing: nothing else. Meta gives you a **free test number**.
- For real customers: a phone number that is **not** used in the normal WhatsApp or WhatsApp
  Business app. (A number can be in only one place. You can move an existing number, but its chat
  history in the phone app does not come along.)

### 5.2 Create the Meta app

1. Open **https://developers.facebook.com** → **My Apps** → **Create app**.
2. Choose the use case **"Connect with customers through WhatsApp"** (older screens: app type
   **Business**, then add the **WhatsApp** product). Link your business portfolio when asked.
3. Open **WhatsApp → API Setup** in the left menu. Here you see:
   - **From:** the free test number, and under it the **Phone number ID**: copy it.
   - **Temporary access token** → **Generate**: copy it. It works for **24 hours** only
     (5.8 explains the permanent token).
   - **To:** click **Manage phone number list** → add **your own mobile number** → enter the code
     WhatsApp sends you. While testing, you can only message numbers on this list (maximum 5).
4. Left menu → **App settings → Basic** → **App secret** → **Show** → copy it.

### 5.3 Fill in `backend/.env`

```
WHATSAPP_TOKEN=EAAG...            (the access token)
WHATSAPP_PHONE_NUMBER_ID=1234567890  (the Phone number ID, NOT the phone number)
WHATSAPP_APP_SECRET=abc123...     (the App secret)
WHATSAPP_TEMPLATE_NAME=hello_world
WHATSAPP_TEMPLATE_LANG=en_US
```

`WHATSAPP_VERIFY_TOKEN` already has a random value. You will paste it into Meta in step 5.5.
`hello_world` is a sample template every new account has; replace it with your own in step 5.8.

### 5.4 Give the server a public address

Meta must be able to call your server over the internet with **HTTPS**, but `localhost` is only
on your computer. For testing, use a free tunnel. Pick one:

- **Cloudflare Tunnel** (no account needed): install `cloudflared`, then run
  ```bash
  cloudflared tunnel --url http://localhost:4000
  ```
- **ngrok** (free account): install ngrok, then run
  ```bash
  ngrok http 4000
  ```

Keep that terminal open. It prints an address like `https://something.trycloudflare.com`.
Put it in `backend/.env` (no slash at the end), then restart the server:

```
PUBLIC_URL=https://something.trycloudflare.com
```

> The free tunnel address **changes every time you restart the tunnel**. When it changes, update
> `PUBLIC_URL` and the Meta webhook (step 5.5). In Part 7 you get a fixed address.

### 5.5 Connect the webhook

1. Dashboard → **Connections** → WhatsApp shows **Connected** with your test number, and under
   **Webhook** the **Callback URL** and **Verify token**, each with a Copy button.
2. Meta app → **WhatsApp → Configuration** → **Webhook** → **Edit**:
   - **Callback URL:** paste the Callback URL (it ends in `/api/webhooks/whatsapp`).
   - **Verify token:** paste the Verify token.
   - Click **Verify and save**. The server terminal prints `[whatsapp] webhook verified by Meta`.
3. Under **Webhook fields** → **Manage** → turn on **messages** → **Done**.
   (Without this, Meta never sends you any messages.)

### 5.6 Test it

1. Dashboard → **Connections** → **Send a test message** → type your mobile number with the
   country code, digits only (for example `94771234567`) → **Send test**.
   You receive the "Hello World" message on WhatsApp.
2. **Reply** to it from your phone: *"What are your opening hours?"*
3. Within a few seconds the message appears in **Smart Inbox** with an AI draft. Approve it.
4. The reply arrives on your phone. In Smart Inbox, the reply gets ticks: **✓** sent, **✓✓** delivered,
   **blue ✓✓** read.

**✅ Check:** Connections shows "Last call from Meta: a few seconds ago", and the reply arrived on your phone.

### 5.7 The 24-hour rule (important)

WhatsApp lets a business send **normal text only within 24 hours of the customer's last message**.
After that, you can only send an **approved template** until the customer writes again.

- In Smart Inbox, a WhatsApp chat older than 24 hours shows a yellow notice with a
  **Send template** button. The customer gets your template. When they answer, the 24-hour window
  opens again and normal replies work.
- If a message cannot be delivered, it turns **red** with Meta's reason in plain words.

### 5.8 Go live with your real number

Do these once testing works:

1. **Add your business number:** Meta app → **WhatsApp → API Setup** → **Add phone number**.
   Enter your business display name (Meta reviews it) and verify the number by SMS or call.
   Copy its new **Phone number ID** into `WHATSAPP_PHONE_NUMBER_ID`.
2. **Permanent access token** (the temporary one dies after 24 hours):
   1. https://business.facebook.com → **Settings** → **Users → System users** → **Add** →
      name `smart-inbox`, role **Admin**.
   2. **Assign assets:** your **app** (full control) and your **WhatsApp account** (full control).
   3. **Generate token** → choose your app → expiry **Never** → permissions
      **whatsapp_business_messaging** and **whatsapp_business_management** → **Generate**.
   4. Copy it into `WHATSAPP_TOKEN`.
3. **Payment method:** WhatsApp Manager → **Payment settings**. Meta charges for some messages;
   check Meta's current WhatsApp pricing page for your country.
4. **Your own template** for re-opening chats: WhatsApp Manager → **Message templates** →
   **Create template** → category **Utility** → language English → body for example:
   *"Hello! We have an update about your message. Please reply here to continue the chat."*
   After Meta approves it (usually minutes), set `WHATSAPP_TEMPLATE_NAME` to its name and
   `WHATSAPP_TEMPLATE_LANG` to its language code (for example `en` or `en_US`, as shown in WhatsApp Manager).
5. Restart the server, open Connections, and send yourself a test again.

> **Policy:** Meta does not allow general "ask me anything" AI chatbots on WhatsApp. Keep the agent
> about **your business** (which this project does), and always let customers reach a person.

---

## Part 6: Daily operation

**Every day**
1. **Dashboard:** see new messages, how many need approval, and the activity log.
2. **Smart Inbox → Needs approval:** for each draft, read it, then:
   - **Approve & send** if it is right,
   - edit the text, then **Send edited reply**, or
   - **Reject** and write your own reply in the box at the bottom.
3. **Red pop-ups** are urgent or angry customers: answer those first.
4. **Tasks:** messages like "my website is down" become tasks. Move them to *Done* when finished.

**What the signs mean**

| You see | Meaning |
| --- | --- |
| ✓ / ✓✓ / blue ✓✓ | WhatsApp reply sent / delivered / read |
| Red message bubble | Not delivered. The reason is written under it |
| "(simulated: channel not connected)" | That channel is not connected: nothing was really sent |
| Yellow 24-hour notice | WhatsApp window closed: use **Send template** |
| "Why: …" | Why the AI did not auto-send (low confidence, complaint, Draft mode…) |

**After 1–2 weeks of good drafts**, let the agent answer simple questions alone:
Settings → **Mode per channel** → **Auto-send** for WhatsApp and/or Email; under
**Message types allowed to auto-send**, tick **FAQ** only; keep confidence at **85%**.
Everything else still comes to you as a draft.

**Emergency:** Settings → **Kill switch** → **Pause all auto-sending**. Drafts are still written.

**Every week: train the agent** (sidebar → **AI agent**). See Part 6B.

---

## Part 6B: Track and train the agent (AI agent page)

The **AI agent** page has four tabs.

**1. Performance: how well is it working?**
- Choose **7 / 30 / 90 days** at the top.
- **How to improve the agent** box: tips the system writes from your numbers, for example
  "FAQ drafts were changed 47% of the time". Follow the **Review now** links.
- **Drafts sent as written** is the main number: of the drafts a person checked, how many were sent
  without changes. Aim for **80% or more** before you turn on Auto-send.
- **Workload:** who answered the messages each day (Claude, the stronger model, the own brain, a backup draft, or no AI at
  all), the AI cost per day, the cost per answered message, and how much of this month's budget is used. Many **backup
  drafts** mean that Claude often could not answer: look at **Connections**.
- **Daily chart:** blue = sent by the AI alone, orange = sent as written, green = edited,
  yellow = rejected. Over the weeks, orange and blue should grow and green and yellow should shrink.
  Hover a day for its numbers; **Show table** shows them as a table.
- **Can you trust the AI's confidence?** For each confidence band, how many drafts were sent as written.
  If the band with your threshold (85%) is high, auto-send is safe. If it is low, raise the
  threshold or add more training first.
- **By message type / channel / language:** find where the agent is weakest.
- **Why the agent asked a person:** the most common reasons a reply waited for you.

**2. Improve: teach it from your corrections**
Every draft you edited, rejected, or that had low confidence appears here, next to what the AI wrote.
For each one:
- **Teach this reply**: saves the better reply as a *training example*. Next time a customer asks
  something similar, the agent copies its style and content.
- **Add as knowledge**: when the AI was wrong because a **fact** was missing (a price, a time), add the
  fact to the knowledge base instead.
- **Dismiss**: nothing to learn (for example, a one-off personal answer).

Two more lists are made by the system. Nothing in them is saved until you click:
- **Suggested examples**: Claude drafts you sent without any change, the most asked question first. One click on
  **Save as training example** teaches them. The customer's name is taken out of the greeting; read the rest for other
  personal details before you save.
- **Missing knowledge**: questions customers asked that the knowledge base does not answer, with a count. Click
  **Add to knowledge**, write the fact, and save.

**Knowledge or example?** A *fact* ("Delivery to Kandy costs Rs. 450") goes in the **knowledge base**.
A *way of answering* (tone, length, what to ask back) goes in **training examples**.

**3. Training examples**
Add, edit, turn off or delete examples. Each one shows how often it was used. You can limit an
example to a message type or a channel. Write the customer message in the customer's own words;
examples work in Sinhala, Singlish and Tamil too.

A yellow note under an example tells you what to check: almost the same question as another example, not used for 30 days,
or a price that is not in the live price list.

**4. Try it**
Type a question and press **Ask the agent**. You see the reply, the type, the confidence, what would
happen (auto-send or draft) and which training examples it used. Nothing is saved or sent.

**How the training works:** with Claude connected, the 5 most similar examples are given to Claude
with every new message. Without Claude (offline demo), an example whose message is at least 60%
similar is reused word for word (never for complaints).

**Weekly routine (15 minutes):** Improve tab → teach or dismiss every item → Try it with 2–3 of the
questions → Performance tab → read the tips.

---

## Part 7: Put it online 24/7

On your laptop, the agent stops when the laptop sleeps, and the tunnel address keeps changing.
For real use, run it on a small cloud server (VPS) with a domain, for example `inbox.yourdomain.com`.

1. Rent a small Linux VPS (1–2 GB RAM is enough) and install **Docker**.
2. Point a domain or subdomain (DNS **A record**) to the server's IP address.
3. Copy the project to the server. In `backend/.env` change:
   ```
   CLIENT_ORIGIN=https://inbox.yourdomain.com
   PUBLIC_URL=https://inbox.yourdomain.com
   GMAIL_REDIRECT_URI=https://inbox.yourdomain.com/api/gmail/oauth/callback
   ```
4. Start it: `docker compose up -d --build`. The app (dashboard + API) runs on port 4000, with MongoDB beside it.
   Your keys stay in `backend/.env` on the server: `.dockerignore` keeps them out of the image. If you built an image with an
   older version of this project, delete it and never share it, because your `.env` is inside it.
5. Put **HTTPS** in front of it. The simplest is [Caddy](https://caddyserver.com): a `Caddyfile` with
   ```
   inbox.yourdomain.com {
       reverse_proxy localhost:4000
   }
   ```
   Caddy gets the HTTPS certificate automatically.
6. **Google Cloud** → your OAuth client → add the new redirect URI from step 3.
7. **Meta** → WhatsApp → Configuration → change the Callback URL to
   `https://inbox.yourdomain.com/api/webhooks/whatsapp`.
8. Open `https://inbox.yourdomain.com`, sign in, go to **Connections** → **Connect Gmail** again
   (the Gmail login is saved in the database, and the online server has its own database).
9. Back up MongoDB regularly (or use MongoDB Atlas, which does it for you).

---

## Part 8: Troubleshooting

Look first at **Connections** (it shows the last error in plain words) and at the **server terminal**.

| Problem | Cause | Fix |
| --- | --- | --- |
| Login says "That token was not accepted" | `ADMIN_TOKEN` differs, or the server was not restarted after editing `.env` | Restart the server; copy the token from `backend/.env` exactly |
| Browser console shows `main.tsx` 404 or `manifest.webmanifest` errors | An old app from another project is still registered on `localhost:5173` | DevTools → Application → Service workers → Unregister → Clear site data → `Ctrl+Shift+R` |
| Gmail still "Not set up" after adding keys | Server not restarted | Restart the server |
| Google: `Error 400: redirect_uri_mismatch` | Redirect URI in Google Cloud differs from `GMAIL_REDIRECT_URI` | Copy it from Connections into Google Cloud exactly (no extra `/`) |
| Google: "Access blocked … has not completed the Google verification process" | You are not a Test user | Google Auth Platform → Audience → Test users → add your Gmail |
| Gmail worked, then stopped with `invalid_grant` | App in Testing (7-day limit) or password changed | Connections → **Connect again**; to stop it, publish the app (4.2) |
| Emails don't appear in Smart Inbox | Sent from the connected account itself; landed in Promotions/Social; arrived before you connected; or it's a newsletter | Test from another account with a plain question; click **Check for new email now** |
| Email (IMAP / SMTP): "rejected the login" | Wrong address or password | Use the **full** email address and the mailbox password; check that you can sign in to webmail with them |
| Email (IMAP / SMTP): "could not reach" | Wrong server name or port, or SECURE does not match the port | Spacemail: `mail.spacemail.com`, 993 / 465, `SECURE=true` |
| Spacemail mail doesn't appear in Smart Inbox | It arrived before the first connection, came from the business address itself, or is a newsletter | Send a plain question from another account; click **Check for new email now** |
| Meta: "The callback URL or verify token couldn't be validated" | Tunnel or server not running, `PUBLIC_URL` wrong, or the token differs | Start both, check `PUBLIC_URL`, copy the token from Connections |
| Webhook verified but WhatsApp messages never arrive | **messages** webhook field not subscribed | Meta → WhatsApp → Configuration → Webhook fields → **messages** on |
| Server log: `webhook rejected: bad signature` | `WHATSAPP_APP_SECRET` is wrong | Copy it again from App settings → Basic, restart |
| WhatsApp error `131030` | Number not on the test recipient list | API Setup → To → add and verify the number |
| WhatsApp error `190` | Access token expired (temporary tokens last 24 h) | Make a permanent System User token (5.8) |
| WhatsApp error `131047` | More than 24 h since the customer wrote | Use **Send template** |
| WhatsApp error `132001` | Template name or language is wrong | Copy the exact name and language from WhatsApp Manager |
| Reply says "(simulated: channel not connected)" | That channel is not connected | Finish Part 4 or 5 |
| Everything becomes a draft, never auto-sent | That is the safe default | See the "Why" line; Part 6 explains Auto-send |
| Replies are basic, or not in the customer's language | Offline demo brain is in use | Add the Claude key (Part 3) |

---

## Quick checklist

- [ ] MongoDB, server and dashboard running; you can sign in
- [ ] Knowledge base filled; Test page answers correctly
- [ ] Claude key added; Connections → AI brain **Connected**
- [ ] Email: **either** Gmail (Google Cloud project + Gmail API + consent screen + OAuth client; **Connect Gmail**) **or** Spacemail/other (`EMAIL_ADDRESS` + `EMAIL_PASSWORD` in `.env`); test email answered
- [ ] WhatsApp: Meta app; token, Phone number ID and App secret in `.env`; `PUBLIC_URL` set; webhook verified with **messages** subscribed; test message answered
- [ ] Real WhatsApp number, permanent token, payment method and own template (to go live)
- [ ] Online server with HTTPS (Part 7)
- [ ] 1–2 weeks in Draft & approve, teaching the agent each week (AI agent → Improve)
- [ ] **Drafts sent as written** at 80%+ for FAQ, then Auto-send for FAQ only
