/**
 * Shows the current public address of the quick tunnel (pm2 service "smart-inbox-tunnel"):  npm run tunnel:address
 * A quick tunnel gets a new address after every restart. Then change PUBLIC_URL in backend/.env and the Callback URL in Meta.
 */
import { config } from './config.js';

const ask = () => fetch('http://127.0.0.1:20241/quicktunnel', { signal: AbortSignal.timeout(5000) }).then((r) => r.json());
const { hostname } = await ask().catch(() => ({}));
if (!hostname) {
  console.error('The tunnel is not running (or is still starting). Look with: pm2 list, and pm2 logs smart-inbox-tunnel');
  process.exitCode = 1;
} else {
  const url = `https://${hostname}`;
  console.log(`Public address:  ${url}`);
  console.log(`Callback URL:    ${url}/api/webhooks/whatsapp`);
  console.log(config.publicUrl === url
    ? 'PUBLIC_URL in backend/.env is the same: OK.'
    : `! PUBLIC_URL in backend/.env is ${config.publicUrl || 'empty'}. Change it to the address above, run "pm2 restart smart-inbox", and change the Callback URL in Meta.`);
}
