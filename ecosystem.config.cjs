const fs = require('node:fs');
const path = require('node:path');

// cloudflared is a program, not part of this project: by default it is in tools\cloudflared, next to the project folder.
const cloudflared = process.env.CLOUDFLARED_PATH || path.join(__dirname, '..', 'tools', 'cloudflared', 'cloudflared.exe');

/**
 * Smart Inbox as a background service (pm2). One process runs the API, reads the mailbox and serves the dashboard
 * on http://localhost:4000. See "Run it as a background service" in README.md.
 * When cloudflared is there, a second service gives it a public https address, so that Meta can deliver WhatsApp messages.
 */
module.exports = {
  apps: [{
    name: 'smart-inbox',
    cwd: path.join(__dirname, 'backend'), // .env is read from here at every start
    script: 'src/index.js',
    // Exactly one copy: every copy reads the mailbox. A second one stops by itself (src/index.js).
    exec_mode: 'fork',
    instances: 1,
    watch: false,
    autorestart: true,
    exp_backoff_restart_delay: 1000, // after a crash: wait 1 second, then longer each time, at most 15 seconds
    env: { NODE_ENV: 'production' },
    filter_env: ['CLAUDE', 'ANTHROPIC'], // only .env decides about Claude, not the window pm2 was started from
    windowsHide: true,
    time: true, // date and time before every log line
  }, ...(fs.existsSync(cloudflared) ? [{
    name: 'smart-inbox-tunnel',
    cwd: path.dirname(cloudflared),
    script: cloudflared,
    interpreter: 'none',
    // A quick tunnel: a new address after every restart. "npm run tunnel:address" reads it from the metrics port.
    args: 'tunnel --no-autoupdate --metrics 127.0.0.1:20241 --url http://localhost:4000',
    exec_mode: 'fork',
    instances: 1,
    autorestart: true,
    exp_backoff_restart_delay: 1000,
    windowsHide: true,
    time: true,
  }] : [])],
};
