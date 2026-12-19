/** Starting the server: only one copy may run, because every copy reads the mailbox, and it waits for a database that is away. Needs MONGODB_URI_TEST. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';

const uri = process.env.MONGODB_URI_TEST?.replace(/(\/[^/?]+)(\?|$)/, '$1-start$2');
const backend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function freePort() {
  const server = net.createServer().listen(0);
  await once(server, 'listening');
  const { port } = server.address();
  server.close();
  await once(server, 'close');
  return port;
}

test('a second copy stops by itself, before it starts reading emails', { skip: !uri && 'set MONGODB_URI_TEST to run', timeout: 60_000 }, async () => {
  const port = await freePort();
  const copies = [];
  const start = () => {
    // No mailbox, no WhatsApp, no prices, no Claude, also when there is a real .env file.
    const env = { ...process.env, PORT: String(port), MONGODB_URI: uri, ADMIN_TOKEN: 'test-token', ANTHROPIC_API_KEY: '', IMAP_ENABLED: 'false', GMAIL_ENABLED: 'false', WHATSAPP_ENABLED: 'false', PRICES_URL: '' };
    const child = spawn(process.execPath, ['src/index.js'], { cwd: backend, env });
    const copy = { child, out: '', exit: once(child, 'exit').then(([code]) => code) };
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { copy.out += d; });
    copies.push(copy);
    return copy;
  };
  const healthy = () => fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.ok, () => false);
  try {
    const first = start();
    while (!(await healthy())) {
      assert.equal(first.child.exitCode, null, first.out);
      await new Promise((r) => { setTimeout(r, 50); });
    }
    const second = start();
    assert.equal(await second.exit, 1);
    assert.match(second.out, /already running on port/);
    assert.ok(!second.out.includes('Smart Inbox API on'), second.out);
    assert.deepEqual([await healthy(), first.child.exitCode], [true, null], 'the first copy goes on');
  } finally {
    for (const c of copies) { c.child.kill(); await c.exit; }
    await mongoose.connect(uri);
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});

test('the database is away: the server waits at the start, goes on when it is lost later, and never stops', { skip: !uri && 'set MONGODB_URI_TEST to run', timeout: 120_000 }, async () => {
  // A door in front of the test database that can be closed, like an internet connection that fails.
  const real = new URL(uri);
  const doorPort = await freePort();
  const open = new Set();
  let door;
  const openDoor = async () => {
    door = net.createServer((a) => {
      const b = net.connect(Number(real.port || 27017), real.hostname);
      for (const [x, y] of [[a, b], [b, a]]) { open.add(x); x.pipe(y); x.on('error', () => y.destroy()); x.on('close', () => { open.delete(x); y.destroy(); }); }
    }).listen(doorPort, '127.0.0.1');
    await once(door, 'listening');
  };
  const closeDoor = async () => { const closed = once(door, 'close'); door.close(); for (const s of open) s.destroy(); await closed; };
  const port = await freePort();
  const away = new URL(uri.replace(/-start/, '-away'));
  const direct = away.href;
  away.host = `127.0.0.1:${doorPort}`;
  away.searchParams.set('directConnection', 'true');
  const env = { ...process.env, PORT: String(port), MONGODB_URI: away.href, ADMIN_TOKEN: 'test-token', ANTHROPIC_API_KEY: '', IMAP_ENABLED: 'false', GMAIL_ENABLED: 'false', WHATSAPP_ENABLED: 'false', PRICES_URL: '' };
  const child = spawn(process.execPath, ['src/index.js'], { cwd: backend, env });
  const exit = once(child, 'exit');
  let out = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { out += d; });
  const settings = () => fetch(`http://127.0.0.1:${port}/api/settings`, { headers: { 'x-admin-token': 'test-token' } }).then(async (r) => { await r.text(); return r.status; }, () => 0);
  const until = async (what, ok) => { while (!(await ok())) { assert.equal(child.exitCode, null, `${what}: ${out}`); await new Promise((r) => { setTimeout(r, 100); }); } };
  try {
    await until('waits', async () => /cannot be reached.*Trying again/.test(out));
    await openDoor();
    await until('starts', async () => await settings() === 200);
    // The indexes are made at the start: wait for them, also to see that waiting for the database did not skip them.
    await mongoose.connect(direct, { autoIndex: false, autoCreate: false });
    await until('indexes', async () => (await mongoose.connection.db.collection('messages').indexes().catch(() => [])).length >= 5);
    let before = -1;
    await until('quiet', async () => { const same = before === open.size; before = open.size; return same; });
    await closeDoor();
    assert.notEqual(await settings(), 200, 'without a database there is an error, not a wrong answer');
    assert.equal(child.exitCode, null, out);
    await openDoor();
    await until('goes on', async () => await settings() === 200);
  } finally {
    child.kill();
    await exit;
    if (door?.listening) await closeDoor();
    await mongoose.disconnect();
    await mongoose.connect(direct);
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
});
