import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import { I18nProvider } from './i18n/index.jsx';
import '@fontsource-variable/inter';
import './styles.css';

// Smart Inbox has no service worker. One found here belongs to another app that used this address
// (localhost:5173): remove it and its caches, so its old files are not loaded into this page.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then(async (registrations) => {
    if (!registrations.length) return;
    await Promise.all(registrations.map((r) => r.unregister()));
    if ('caches' in window) for (const key of await caches.keys()) await caches.delete(key);
    console.info(`Smart Inbox: removed ${registrations.length} service worker(s) left by another app on this address.`);
  }).catch(() => {});
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <I18nProvider>
      <App />
    </I18nProvider>
  </StrictMode>,
);
