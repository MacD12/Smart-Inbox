const path = require('node:path');

/**
 * Smart Inbox as a background service (pm2). One process runs the API, reads the mailbox and serves the dashboard
 * on http://localhost:4000. See "Run it as a background service" in README.md.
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
  }],
};
