/** Starting the server: only one copy may run, because every copy reads the mailbox. Needs MONGODB_URI_TEST. */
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
