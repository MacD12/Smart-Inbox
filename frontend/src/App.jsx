import { useEffect, useState } from 'react';
import { api, getToken, setToken, clearToken, subscribe } from './api.js';
import { useI18n } from './i18n/context.js';
import { LanguageSwitcher } from './i18n/index.jsx';
import Dashboard from './pages/Dashboard.jsx';
import Inbox from './pages/Inbox.jsx';
import Knowledge from './pages/Knowledge.jsx';
import Tasks from './pages/Tasks.jsx';
import Settings from './pages/Settings.jsx';
import Simulator from './pages/Simulator.jsx';
import Connections from './pages/Connections.jsx';
import Agent from './pages/Agent.jsx';
import Brain from './pages/Brain.jsx';
import Toasts from './components/Toasts.jsx';
import AiBanner from './components/AiBanner.jsx';
import {
  LayoutDashboard, Brain as BrainIcon, Inbox as InboxIcon, ListTodo, BookOpen, Bot, FlaskConical, Cable, Settings as SettingsIcon,
  LogOut, MessageCircle, Sparkles, ShieldCheck, KeyRound, Eye, EyeOff, ArrowRight, LoaderCircle,
} from 'lucide-react';

const PAGES = [
  { id: 'dashboard', Icon: LayoutDashboard },
  { id: 'brain', Icon: BrainIcon },
  { id: 'inbox', Icon: InboxIcon },
  { id: 'tasks', Icon: ListTodo },
  { id: 'knowledge', Icon: BookOpen },
  { id: 'agent', Icon: Bot },
  { id: 'simulator', Icon: FlaskConical },
  { id: 'channels', Icon: Cable },
  { id: 'settings', Icon: SettingsIcon },
];

function Logo({ light = false }) {
  return (
    <div className={`logo ${light ? 'light' : ''}`}>
      <span className="logo-mark"><InboxIcon size={18} strokeWidth={2.2} /></span>
      <span>Smart<b>Inbox</b></span>
    </div>
  );
}

function Login({ onLogin }) {
  const { t } = useI18n();
  const [value, setValue] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(e) {
    e.preventDefault();
    if (!value.trim()) return;
    setBusy(true);
    setError('');
    setToken(value.trim());
    try { await api('/settings'); onLogin(); } catch { clearToken(); setError(t('login.error')); setBusy(false); }
  }
  const points = [[MessageCircle, 'login.point1'], [Sparkles, 'login.point2'], [ShieldCheck, 'login.point3']];
  return (
    <div className="login">
      <aside className="login-brand">
        <Logo light />
        <div className="login-hero">
          <h1>{t('login.heroTitle')}</h1>
          <p>{t('login.heroText')}</p>
          <ul className="login-points">
            {points.map(([Icon, key]) => <li key={key}><span><Icon size={18} /></span>{t(key)}</li>)}
          </ul>
        </div>
        <div className="login-chat" aria-hidden="true">
          <div className="msg in">{t('login.sampleQ')}</div>
          <div className="msg out">
            <small><Sparkles size={12} /> {t('login.sampleTag')}</small>
            {t('login.sampleA')}
          </div>
        </div>
      </aside>

      <main className="login-main">
        <div className="login-top"><LanguageSwitcher /></div>
        <form className="login-form" onSubmit={submit}>
          <span className="login-icon"><KeyRound size={22} /></span>
          <h2>{t('login.title')}</h2>
          <p className="muted">{t('login.subtitle')}</p>
          <label>
            {t('login.tokenLabel')}
            <div className="password">
              <input type={show ? 'text' : 'password'} placeholder={t('login.placeholder')} value={value}
                onChange={(e) => setValue(e.target.value)} autoFocus autoComplete="current-password" spellCheck={false} />
              <button type="button" className="icon-btn" onClick={() => setShow(!show)} aria-label={show ? t('login.hide') : t('login.show')} title={show ? t('login.hide') : t('login.show')}>
                {show ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </label>
          {error && <p className="form-error">{error}</p>}
          <button className="primary big" disabled={busy || !value.trim()}>
            {busy ? <LoaderCircle size={18} className="spin" /> : <>{t('login.submit')}<ArrowRight size={18} /></>}
          </button>
          <p className="hint">{t('login.hint')}</p>
        </form>
      </main>
    </div>
  );
}

export default function App() {
  const { t } = useI18n();
  const [authed, setAuthed] = useState(!!getToken());
  const [page, setPage] = useState('dashboard');
  const [pageOptions, setPageOptions] = useState({}); // what a link asked the page to open with
  const [present, setPresent] = useState(false); // AI brain > Client view: only that page is on screen
  const [openConversation, setOpenConversation] = useState(null);
  const [tick, setTick] = useState(0); // bumps on message/conversation updates so pages refetch
  const [channelTick, setChannelTick] = useState(0); // bumps on connection status updates (every email check)
  const [aiTick, setAiTick] = useState(0); // bumps when Claude is stopped, paused or opened again
  const [toasts, setToasts] = useState([]);
  const [badge, setBadge] = useState(0);

  useEffect(() => {
    if (!authed) return undefined;
    const refreshBadge = () => api('/stats').then((s) => setBadge(s.awaitingApproval)).catch((e) => e.status === 401 && logout());
    refreshBadge();
    const unsub = subscribe((type, data) => {
      // The server reports connection status after every email check (about once a minute).
      // Only the Connections page shows that, so don't reload the other pages and the badge for it.
      if (type === 'channels.updated') { setChannelTick((n) => n + 1); return; }
      if (type === 'ai.status') { setAiTick((n) => n + 1); return; }
      setTick((n) => n + 1);
      refreshBadge();
      if (type === 'alert') {
        const id = crypto.randomUUID();
        // Store the raw data; the toast translates it when rendering, so it follows language changes.
        setToasts((list) => [...list, { ...data, id }]);
        setTimeout(() => setToasts((list) => list.filter((x) => x.id !== id)), 8000);
      }
    });
    return unsub;
  }, [authed]);

  function logout() { clearToken(); setAuthed(false); }
  function go(id, options = {}) { setPageOptions(options); setPage(id); }
  function openInInbox(id) { setOpenConversation(id); go('inbox'); }

  if (!authed) return <Login onLogin={() => setAuthed(true)} />;

  return (
    <div className={`layout ${present ? 'presenting' : ''}`}>
      {!present && <aside className="sidebar">
        <Logo />
        <nav>
          {PAGES.map(({ id, Icon }) => (
            <button key={id} className={page === id ? 'active' : ''} onClick={() => go(id)} aria-current={page === id ? 'page' : undefined}>
              <Icon size={18} className="icon" />{t(`nav.${id}`)}
              {id === 'inbox' && badge > 0 && <span className="badge">{badge}</span>}
            </button>
          ))}
        </nav>
        <div className="sidebar-foot">
          <LanguageSwitcher />
          <button className="logout" onClick={logout}><LogOut size={16} />{t('app.signOut')}</button>
        </div>
      </aside>}
      <main className="content">
        {!present && <AiBanner tick={aiTick} onNavigate={go} />}
        {page === 'dashboard' && <Dashboard tick={tick} onOpen={openInInbox} onOpenBrain={() => go('brain')} />}
        {page === 'brain' && <Brain tick={tick} present={present} onPresent={setPresent} onNavigate={go} />}
        {page === 'inbox' && <Inbox tick={tick} selectedId={openConversation} onSelect={setOpenConversation} onNavigate={go} />}
        {page === 'tasks' && <Tasks tick={tick} onOpen={openInInbox} />}
        {page === 'knowledge' && <Knowledge initialQuery={pageOptions.query} newFact={pageOptions.title == null ? null : pageOptions} />}
        {page === 'agent' && <Agent tick={tick} onOpen={openInInbox} onNavigate={go} initialTab={pageOptions.tab} />}
        {page === 'simulator' && <Simulator tick={tick} onOpen={openInInbox} onNavigate={go} />}
        {page === 'channels' && <Connections tick={`${tick}-${channelTick}`} />}
        {page === 'settings' && <Settings />}
      </main>
      {!present && <Toasts items={toasts} onOpen={openInInbox} onNavigate={go} />}
    </div>
  );
}
