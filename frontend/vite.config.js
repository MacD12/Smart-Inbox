import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Where the API server runs (override with API_TARGET=http://host:port, e.g. for testing).
const API = process.env.API_TARGET || 'http://localhost:4000';

/** The live-updates URL carries the admin token (?token=...): never print it. */
const redact = (url = '') => url.replace(/([?&]token=)[^&]*/gi, '$1[hidden]');
const time = () => new Date().toLocaleTimeString();
const UNREACHABLE = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EHOSTUNREACH']);

/**
 * Proxy errors are handled here instead of by Vite's logger, which prints a stack trace per request
 * (and the full URL, token included). While the API server is down (it restarts on every code change),
 * one line is printed when it goes away and one when it is back; requests get a clear 503 message.
 */
function quietProxy(proxy) {
  let down = false;
  const reply = (res, status, error) => {
    if (res && typeof res.writeHead === 'function' && !res.headersSent) {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error }));
    } else if (res && typeof res.end === 'function' && !res.writableEnded) res.end();
    else if (res && typeof res.destroy === 'function') res.destroy(); // websocket upgrade socket
  };

  proxy.on('proxyRes', () => {
    if (down) console.log(`${time()} [api] API server is back on ${API}.`);
    down = false;
  });

  const on = proxy.on.bind(proxy);
  // Vite adds its own error logger after this hook runs: swallow it, ours below replaces it.
  proxy.on = (event, listener) => (event === 'error' ? proxy : on(event, listener));
  on('error', (err, req, res) => {
    const url = req?.url || '';
    // The live-updates stream is cut whenever the API restarts; the browser reconnects by itself.
    if (url.startsWith('/api/events') && err?.code === 'ECONNRESET') return reply(res, 503, 'reconnecting');
    if (UNREACHABLE.has(err?.code)) {
      if (!down) console.warn(`${time()} [api] API server on ${API} is not reachable (${err.code}). It may be restarting; if this stays, start it with "npm run dev" in the backend folder.`);
      down = true;
      return reply(res, 503, 'The API server is not running or is restarting. Please try again in a few seconds.');
    }
    console.warn(`${time()} [api] proxy error on ${redact(url)}: ${err?.code || err?.message}`);
    reply(res, 502, 'The API server could not be reached.');
  });
}

/**
 * Other projects on this computer (the POS / PMS apps) also run on localhost:5173 and install an
 * offline "service worker". The browser keeps it for this address, so it loads THAT app's files
 * (main.tsx, manifest.webmanifest, pwa-entry-point-loaded) here and they fail.
 * Smart Inbox has no service worker. When the browser checks the old worker for an update, it gets
 * this script instead: it deletes the old app's caches, removes itself and reloads the open tabs.
 */
const SW_PATHS = new Set(['/sw.js', '/dev-sw.js', '/service-worker.js', '/serviceWorker.js', '/registerSW.js']);
const SW_REMOVER = `// Smart Inbox: removes a service worker left here by another app on the same address.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil((async () => {
  for (const key of await caches.keys()) await caches.delete(key);
  await self.registration.unregister();
  for (const client of await self.clients.matchAll({ type: 'window' })) client.navigate(client.url);
})()));
`;
const MANIFEST = JSON.stringify({ name: 'Smart Inbox', short_name: 'Smart Inbox', start_url: '/', display: 'browser' });

function removeOtherAppsServiceWorker() {
  return {
    name: 'remove-other-apps-service-worker',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = (req.url || '').split('?')[0];
        if (SW_PATHS.has(path)) {
          res.writeHead(200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store', 'Service-Worker-Allowed': '/' });
          return res.end(path === '/registerSW.js' ? '' : SW_REMOVER);
        }
        // An old cached page still links a manifest: give it a valid one instead of HTML (stops "Syntax error").
        if (path === '/manifest.webmanifest' || path === '/manifest.json') {
          res.writeHead(200, { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-store' });
          return res.end(MANIFEST);
        }
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), removeOtherAppsServiceWorker()],
  // Pre-bundle the icon library on start, so the first page load does not trigger a second reload.
  optimizeDeps: { include: ['lucide-react'] },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: API, changeOrigin: true, configure: quietProxy },
    },
  },
});
