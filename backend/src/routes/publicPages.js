import { Router } from 'express';

/**
 * The two public pages Meta asks for: /privacy and /data-deletion. Fixed text only: no login, no database, no customer data.
 * Keep them true: when the app starts to store something else, or somewhere else, change the text here too.
 */
const CONTACT = 'surfer@grobern.com'; // test mailbox: change it to The Surfer's own address after the owner agrees
const mail = `<a href="mailto:${CONTACT}">${CONTACT}</a>`;

const page = (title, body) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} | The Surfer</title>
<style>
body { margin: 0; background: #fff; color: #1f2937; font: 17px/1.6 system-ui, "Segoe UI", Arial, sans-serif; }
main { max-width: 680px; margin: 0 auto; padding: 40px 20px 60px; }
h1 { font-size: 28px; line-height: 1.25; margin: 0 0 8px; }
h2 { font-size: 19px; margin: 28px 0 4px; }
p { margin: 8px 0; }
ul, ol { margin: 8px 0; padding-left: 22px; }
a { color: #0a67b3; }
footer { margin-top: 36px; padding-top: 14px; border-top: 1px solid #e5e7eb; font-size: 15px; color: #4b5563; }
</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;

const PRIVACY = page('Privacy', `<h1>Privacy</h1>
<p>The Surfer, Weligama, Sri Lanka, uses a system called Smart Inbox to answer messages sent to us by WhatsApp and email. This page says what it does with your data.</p>
<h2>What we store</h2>
<ul>
<li>The messages you send us, and our replies</li>
<li>Your name, as shown in WhatsApp or in your email</li>
<li>Your phone number or email address</li>
<li>Short notes about the chat, for example its topic and language</li>
</ul>
<h2>Why</h2>
<p>To answer you, to help with your booking or stay, and to make our answers better.</p>
<h2>AI helps us write</h2>
<p>Replies may be drafted by AI (Claude, made by Anthropic). To do this, your message is sent to Anthropic. You can always ask to talk to a person from our team.</p>
<h2>Where it is stored</h2>
<p>In an online database, MongoDB Atlas. We also keep backup copies for up to 14 days. WhatsApp messages also pass through Meta, and emails through our email provider.</p>
<h2>How long we keep it</h2>
<p>As long as we need it to answer you and to help with your stay, or until you ask us to delete it.</p>
<h2>Your choice</h2>
<p>You can ask us what we store about you, ask us to correct it, or <a href="/data-deletion">ask us to delete it</a>.</p>
<footer>Questions? Write to ${mail}.</footer>`);

const DATA_DELETION = page('Delete your data', `<h1>Delete your data</h1>
<p>You can ask The Surfer to delete the messages and contact details we have stored about you.</p>
<ol>
<li>Send an email to ${mail} with the subject "Delete my data".</li>
<li>Write the phone number or email address you used to contact us, so that we can find your messages.</li>
</ol>
<p>We may ask you a short question to make sure the request is really from you.</p>
<p>We delete your data within 30 days, and tell you when it is done. If the law says we must keep something, for example a payment record, we will tell you.</p>
<footer>See also: <a href="/privacy">Privacy</a></footer>`);

const r = Router();
r.get('/privacy', (_req, res) => res.type('html').send(PRIVACY));
r.get('/data-deletion', (_req, res) => res.type('html').send(DATA_DELETION));

export default r;
