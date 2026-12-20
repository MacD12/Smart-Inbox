/** "npm run dev" must not start a second copy when the background service is running. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const backend = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function check(port) {
  const child = spawn(process.execPath, ['src/dev-check.js'], { cwd: backend, env: { ...process.env, PORT: String(port) } });
  let out = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => { out += d; });
  const [code] = await once(child, 'close');
  return { code, out };
}

test('npm run dev: stops with a clear message when Smart Inbox is running, goes on when it is not', async () => {
  let body = '{"ok":true}';
  const server = http.createServer((_req, res) => res.end(body)).listen(0);
  await once(server, 'listening');
  const { port } = server.address();
  try {
    const running = await check(port);
    assert.equal(running.code, 0, running.out);
    assert.match(running.out, new RegExp(`already running: open http://localhost:${port}`));
    body = '<html>another app</html>';
    assert.equal((await check(port)).code, 1, 'another program on the port is not Smart Inbox');
  } finally {
    server.close();
    await once(server, 'close');
  }
  assert.equal((await check(port)).code, 1);
});
