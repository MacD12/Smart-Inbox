import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

process.env.NODE_ENV = 'test';
let server;
let base;
let config;
let saved;

before(async () => {
  ({ config } = await import('../src/config.js'));
  saved = { ...config.whatsapp };
  Object.assign(config.whatsapp, { verifyToken: 'my-verify-token', appSecret: 'my-app-secret' });
  const { createApp } = await import('../src/app.js');
  await new Promise((ok) => { server = createApp().listen(0, ok); });
  base = `http://localhost:${server.address().port}`;
});
after(() => { Object.assign(config.whatsapp, saved); server.close(); });

test('privacy and data deletion pages open without a login and say what they must', async () => {
  const get = async (path) => {
    const res = await fetch(base + path);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/html/);
    return res.text();
  };
  const privacy = await get('/privacy');
  for (const text of ['messages you send us', 'Your name', 'phone number or email', 'Anthropic', 'MongoDB Atlas', 'How long we keep it', 'surfer@grobern.com']) assert.ok(privacy.includes(text), text);
  const deletion = await get('/data-deletion');
  for (const text of ['phone number or email', 'within 30 days', 'surfer@grobern.com']) assert.ok(deletion.includes(text), text);
  for (const html of [privacy, deletion]) assert.doesNotMatch(html, /<script|id="root"/); // not the dashboard
});

test('customer data still needs the login', async () => {
  for (const path of ['/api/conversations', '/api/settings', '/api/channels', '/api/stats']) assert.equal((await fetch(base + path)).status, 401, path);
});

test('Meta can verify the webhook only with the right verify token', async () => {
  const verify = (token) => fetch(`${base}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=12345`);
  const ok = await verify('my-verify-token');
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), '12345');
  assert.equal((await verify('wrong')).status, 403);
  assert.equal((await verify('')).status, 403);
});

test('a webhook call needs a valid Meta signature when the app secret is set', async () => {
  const body = JSON.stringify({ object: 'whatsapp_business_account', entry: [] });
  const sign = (secret) => `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
  const post = (signature) => fetch(`${base}/api/webhooks/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json', ...(signature && { 'x-hub-signature-256': signature }) }, body });
  assert.equal((await post()).status, 401);
  assert.equal((await post(sign('another-secret'))).status, 401);
  assert.equal((await post(sign('my-app-secret'))).status, 200);
});
