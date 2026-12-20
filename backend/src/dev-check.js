/**
 * Runs first in "npm run dev": is Smart Inbox already running (the pm2 background service)?
 * Yes: say where it is and stop, exit code 0. Without this check "node --watch" starts a second copy again after every file change.
 * No: exit code 1, and package.json goes on with the development server ("check || server").
 */
import { config } from './config.js';

const url = `http://localhost:${config.port}`;
const running = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(3000) }).then(async (r) => (await r.json()).ok === true).catch(() => false);
if (running) {
  console.log(`Smart Inbox is already running: open ${url}`);
  console.log('Nothing more to start. To work on the server code: "pm2 stop smart-inbox", then "npm run dev" again, and "pm2 start smart-inbox" when you are done.');
} else {
  process.exitCode = 1;
}
