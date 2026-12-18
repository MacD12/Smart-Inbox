import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { useI18n } from '../i18n/context.js';
import { contactLabel, niceMax, tipPosition } from '../format.js';
import { ChannelPill, CategoryPill } from '../components/Pills.jsx';
import WorkloadCard from '../components/WorkloadCard.jsx';
import CacheCard from '../components/CacheCard.jsx';
import ReadinessCard from '../components/ReadinessCard.jsx';
import { MissingKnowledge, SuggestedExamples } from '../components/LearnQueue.jsx';
import DecisionPanel from '../components/DecisionPanel.jsx';

const CATEGORIES = ['faq', 'lead', 'support', 'payment', 'project_update', 'complaint', 'personal', 'other'];
const SERIES = ['auto', 'approved', 'edited', 'rejected']; // fixed order = fixed colour slot (see styles.css --s1..--s4)
const TABS = ['performance', 'improve', 'examples', 'try'];

const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`);

/** AI agent: track its work, review its mistakes, teach it, and try it. */
export default function Agent({ tick, onOpen, onNavigate, initialTab = 'performance' }) {
  const { t } = useI18n();
  const [tab, setTab] = useState(initialTab);
  return (
    <div className="agent">
      <h2>{t('agent.title')}</h2>
      <p className="muted">{t('agent.intro')}</p>
      <div className="tabs agent-tabs">
        {TABS.map((x) => <button key={x} className={tab === x ? 'active' : ''} onClick={() => setTab(x)}>{t(`agent.tab.${x}`)}</button>)}
      </div>
      {tab === 'performance' && <Performance tick={tick} goTo={setTab} />}
      {tab === 'improve' && <Improve onOpen={onOpen} />}
      {tab === 'examples' && <Examples />}
      {tab === 'try' && <TryIt onNavigate={onNavigate} />}
    </div>
  );
}

// ---------------- Performance ----------------

function Performance({ tick, goTo }) {
  const { t } = useI18n();
  const [days, setDays] = useState(30);
  const [p, setP] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => { api(`/agent/performance?days=${days}`).then(setP).catch((e) => setError(e.message)); }, [days, tick]);
  if (!p) return <p className={error ? 'error' : 'muted'}>{error || t('common.loading')}</p>;
  const k = p.totals;

  return (
    <>
      <div className="row period">
        <span className="muted">{t('agent.period')}</span>
        <div className="segmented">
          {[7, 30, 90].map((d) => <button key={d} className={days === d ? 'active' : ''} onClick={() => setDays(d)}>{t('agent.days', { n: d })}</button>)}
        </div>
      </div>

      <Suggestions list={p.suggestions} goTo={goTo} />

      <div className="agent-kpis">
        <Tile label={t('agent.kpi.received')} value={p.inbound} />
        <Tile label={t('agent.kpi.aiReplies')} value={k.aiReplies} note={t('agent.kpi.pending', { n: k.pending })} />
        <Tile label={t('agent.kpi.auto')} value={pct(k.autoRate)} note={t('agent.kpi.autoNote', { n: k.auto })} />
        <Tile label={t('agent.kpi.accepted')} value={pct(k.acceptedRate)} note={t('agent.kpi.ofReviewed', { n: k.reviewed })} highlight />
        <Tile label={t('agent.kpi.edited')} value={pct(k.editedRate)} note={t('agent.kpi.count', { n: k.edited })} />
        <Tile label={t('agent.kpi.rejected')} value={pct(k.rejectedRate)} note={t('agent.kpi.count', { n: k.rejected })} />
        <Tile label={t('agent.kpi.confidence')} value={pct(k.avgConfidence)} />
        <Tile label={t('agent.kpi.examples')} value={p.training.activeExamples} note={t('agent.kpi.examplesNote', { uses: p.training.exampleUses, kb: p.training.knowledge })} />
      </div>

      <div className="card">
        <h3>{t('agent.daily.title')}</h3>
        <p className="muted small">{t('agent.daily.help')}</p>
        <DailyChart daily={p.daily} />
      </div>

      <WorkloadCard days={days} tick={tick} />
      <CacheCard days={days} tick={tick} />
      <ReadinessCard tick={tick} />

      <div className="grid2">
        <div className="card">
          <h3>{t('agent.calib.title')}</h3>
          <p className="muted small">{t('agent.calib.help')}</p>
          <Calibration buckets={p.calibration} threshold={p.threshold} />
        </div>
        <div className="card">
          <h3>{t('agent.reasons.title')}</h3>
          <p className="muted small">{t('agent.reasons.help')}</p>
          {p.reasons.length === 0 ? <p className="muted">{t('agent.none')}</p> : (
            <ul className="reasons">
              {p.reasons.map((r) => (
                <li key={r.code}>
                  <span>
                    {t(`agent.reason.${r.code}`, { threshold: pct(p.threshold) })}
                    {r.details.length > 0 && (
                      <small className="muted">
                        {r.code === 'ai' ? r.details.map((d) => `“${d}”`).join(' · ') : r.details.map((d) => t(`category.${d}`)).join(', ')}
                      </small>
                    )}
                  </span>
                  <b>{r.n}</b>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="card">
        <h3>{t('agent.byCategory')}</h3>
        <BreakdownTable rows={p.byCategory} label={(key) => t(`category.${key}`)} />
      </div>
      <div className="grid2">
        <div className="card">
          <h3>{t('agent.byChannel')}</h3>
          <BreakdownTable rows={p.byChannel} label={(key) => t(`channel.${key}`)} compact />
        </div>
        <div className="card">
          <h3>{t('agent.byLanguage')}</h3>
          <LanguageTable rows={p.byLanguage} />
        </div>
      </div>
    </>
  );
}

function Tile({ label, value, note, highlight }) {
  return (
    <div className={`kpi ${highlight ? 'hl' : ''}`}>
      <span>{label}</span>
      <b>{value}</b>
      {note && <small className="muted">{note}</small>}
    </div>
  );
}

function Suggestions({ list, goTo }) {
  const { t } = useI18n();
  if (!list?.length) return null;
  const goal = { reviewEdits: 'improve', weakCategory: 'improve', fewKnowledge: null, offlineBrain: null };
  return (
    <div className="card suggestions">
      <h3>{t('agent.suggest.title')}</h3>
      <ul>
        {list.map((s, i) => (
          <li key={i}>
            {t(`agent.suggest.${s.code}`, { ...s, category: s.category ? t(`category.${s.category}`) : '' })}
            {goal[s.code] && <> <button className="link" onClick={() => goTo(goal[s.code])}>{t('agent.suggest.go')}</button></>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Stacked columns: what happened to the agent's replies each day. Legend + hover tooltip + table view. */
function DailyChart({ daily }) {
  const { t, locale } = useI18n();
  const [hover, setHover] = useState(null);
  const [showTable, setShowTable] = useState(false);
  const fmt = useMemo(() => new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' }), [locale]);
  const label = (d) => fmt.format(new Date(`${d}T00:00:00Z`));
  const totals = daily.map((d) => SERIES.reduce((s, k) => s + d[k], 0));
  const max = Math.max(...totals);
  if (!max) return <p className="muted">{t('agent.daily.empty')}</p>;
  const top = niceMax(max);
  const ticks = [top, top / 2, 0];
  const labelEvery = Math.ceil(daily.length / 7);

  return (
    <div className="viz">
      <div className="legend">
        {SERIES.map((k, i) => <span key={k}><i className={`sw s${i + 1}`} />{t(`agent.series.${k}`)}</span>)}
        <button className="link" onClick={() => setShowTable(!showTable)}>{showTable ? t('agent.chart') : t('agent.table')}</button>
      </div>
      {showTable ? (
        <div className="table-wrap">
          <table className="data">
            <thead><tr><th>{t('agent.date')}</th>{SERIES.map((k) => <th key={k}>{t(`agent.series.${k}`)}</th>)}</tr></thead>
            <tbody>
              {daily.filter((_, i) => totals[i]).map((d) => (
                <tr key={d.date}><td>{label(d.date)}</td>{SERIES.map((k) => <td key={k}>{d[k]}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="cols-wrap">
          <div className="y-axis">{ticks.map((v) => <span key={v}>{v}</span>)}</div>
          <div className="cols" onMouseLeave={() => setHover(null)}>
            {ticks.map((v) => <div key={v} className="grid-line" style={{ bottom: `${(v / top) * 100}%` }} />)}
            {daily.map((d, i) => (
              <div key={d.date} className="col" onMouseEnter={() => setHover(i)} onFocus={() => setHover(i)} tabIndex={0}
                aria-label={`${label(d.date)}: ${SERIES.map((k) => `${t(`agent.series.${k}`)} ${d[k]}`).join(', ')}`}>
                <div className="stack" style={{ height: `${(totals[i] / top) * 100}%` }}>
                  {SERIES.map((k, s) => d[k] > 0 && <div key={k} className={`seg s${s + 1}`} style={{ flexGrow: d[k] }} />)}
                </div>
                {i % labelEvery === 0 && <span className="x">{label(d.date)}</span>}
              </div>
            ))}
            {hover != null && (
              <div className="tip" style={tipPosition(hover, daily.length)}>
                <b>{label(daily[hover].date)}</b>
                {SERIES.map((k, s) => <div key={k}><i className={`sw s${s + 1}`} />{t(`agent.series.${k}`)}<span>{daily[hover][k]}</span></div>)}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Single series: of the drafts a person reviewed, how many were sent as written, per confidence band. */
function Calibration({ buckets, threshold }) {
  const { t } = useI18n();
  const any = buckets.some((b) => b.reviewed);
  if (!any) return <p className="muted">{t('agent.calib.empty')}</p>;
  return (
    <div className="hbars">
      {buckets.map((b) => (
        <div key={b.key} className="hbar-row" title={t('agent.calib.tip', { band: b.key, n: b.reviewed, ok: b.approved })}>
          <span className="hbar-label">
            {b.key.replace('-', '–')}%
            <small className="muted"> · {t('agent.calib.reviewed', { n: b.reviewed })}</small>
            {b.containsThreshold && <small className="threshold"> · {t('agent.calib.threshold', { pct: Math.round(threshold * 100) })}</small>}
          </span>
          <span className="hbar-track">
            {b.reviewed > 0 && <span className="hbar-fill" style={{ width: `${Math.max(2, b.acceptedRate * 100)}%` }} />}
            <span className="hbar-value">{b.reviewed ? pct(b.acceptedRate) : '—'}</span>
          </span>
        </div>
      ))}
    </div>
  );
}

function BreakdownTable({ rows, label, compact }) {
  const { t } = useI18n();
  if (!rows.length) return <p className="muted">{t('agent.none')}</p>;
  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr>
            <th />
            <th>{t('agent.col.replies')}</th>
            <th>{t('agent.col.auto')}</th>
            <th>{t('agent.col.accepted')}</th>
            {!compact && <th>{t('agent.col.edited')}</th>}
            {!compact && <th>{t('agent.col.rejected')}</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>{label(r.key)}</td>
              <td>{r.aiReplies + r.manual}</td>
              <td>{pct(r.autoRate)}</td>
              <td><Rate value={r.acceptedRate} n={r.reviewed} /></td>
              {!compact && <td>{pct(r.editedRate)}</td>}
              {!compact && <td>{pct(r.rejectedRate)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LanguageTable({ rows }) {
  const { languageName } = useI18n();
  return <BreakdownTable rows={rows} label={(key) => languageName(key)} compact />;
}

/** A rate with a quiet sample size, so 100% of 1 doesn't look like 100% of 100. */
function Rate({ value, n }) {
  const { t } = useI18n();
  return <span>{pct(value)} <small className="muted">{t('agent.ofN', { n })}</small></span>;
}

// ---------------- Improve ----------------

const REVIEW_TYPES = ['edited', 'rejected', 'lowconf', 'suggested', 'gaps'];

function Improve({ onOpen }) {
  const { t } = useI18n();
  const [type, setType] = useState('edited');
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  // The last two tabs load their own list; the counts of all tabs come from here.
  const load = () => api(`/agent/review?type=${type}`).then(setData).catch((e) => setError(e.message));
  useEffect(() => { setData(null); load(); }, [type]); // eslint-disable-line react-hooks/exhaustive-deps

  const done = (messageId) => setData((d) => ({
    ...d,
    items: d.items.filter((i) => i.messageId !== messageId),
    counts: { ...d.counts, [type]: Math.max(0, d.counts[type] - 1) },
  }));

  return (
    <>
      <p className="muted">{t('agent.improve.intro')}</p>
      <div className="tabs">
        {REVIEW_TYPES.map((x) => (
          <button key={x} className={type === x ? 'active' : ''} onClick={() => setType(x)}>
            {t(`agent.review.${x}`)}{data?.counts?.[x] ? ` (${data.counts[x]})` : ''}
          </button>
        ))}
      </div>
      <p className="muted small">{t(`agent.review.${type}.help`)}</p>
      {error && <p className="error">{error}</p>}
      {!data ? <p className="muted">{t('common.loading')}</p>
        : type === 'suggested' ? <SuggestedExamples onOpen={onOpen} onDone={done} />
        : type === 'gaps' ? <MissingKnowledge onOpen={onOpen} onDone={done} />
        : data.items.length === 0 ? <p className="muted card">{t('agent.review.empty')}</p>
          : data.items.map((item) => <ReviewItem key={item.messageId} item={item} type={type} onDone={done} onOpen={onOpen} />)}
    </>
  );
}

function ReviewItem({ item, type, onDone, onOpen }) {
  const { t, timeAgo } = useI18n();
  const [reply, setReply] = useState(item.finalReply || item.aiDraft);
  const [kb, setKb] = useState(null); // { title, content } when "add to knowledge" is open
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function run(fn) {
    setBusy(true); setError('');
    try { await fn(); onDone(item.messageId); } catch (e) { setError(e.message); setBusy(false); }
  }
  const teach = () => run(() => api('/agent/examples', {
    method: 'POST',
    body: { customerMessage: item.customerMessage, idealReply: reply, category: item.category || '', language: item.language || '', source: type, messageId: item.messageId },
  }));
  const addKnowledge = () => run(async () => {
    await api('/knowledge', { method: 'POST', body: { title: kb.title, content: kb.content, tags: [] } });
    await api(`/agent/review/${item.messageId}`, { method: 'POST', body: { status: 'learned' } });
  });
  const dismiss = () => run(() => api(`/agent/review/${item.messageId}`, { method: 'POST', body: { status: 'dismissed' } }));

  return (
    <div className="card review">
      <div className="row">
        <span className="pills">
          <b>{contactLabel(item.contact || {}, t('contact.unknown'))}</b>
          {item.channel && <ChannelPill channel={item.channel} />}
          {item.category && <CategoryPill category={item.category} />}
          {item.confidence != null && <span className="pill">{t('draft.confident', { pct: Math.round(item.confidence * 100) })}</span>}
        </span>
        <span className="muted small">{timeAgo(item.createdAt)} · <button className="link" onClick={() => onOpen(item.conversationId)}>{t('tasks.openChat')}</button></span>
      </div>
      <div className="compare">
        <div>
          <h4>{t('agent.review.customer')}</h4>
          <div className="quote" dir="auto">{item.customerMessage || '—'}</div>
        </div>
        <div>
          <h4>{t('agent.review.aiDraft')}</h4>
          <div className="quote draft-text" dir="auto">{item.aiDraft}</div>
          {item.reason && <div className="why">{t('inbox.why', { reason: item.reason })}</div>}
        </div>
      </div>
      <label>{t('agent.review.better')}
        <textarea dir="auto" rows={Math.min(8, Math.max(3, reply.split('\n').length + 1))} value={reply} onChange={(e) => setReply(e.target.value)} />
      </label>
      {kb && (
        <div className="kb-form">
          <label>{t('agent.review.kbTitle')}<input value={kb.title} onChange={(e) => setKb({ ...kb, title: e.target.value })} /></label>
          <label>{t('agent.review.kbContent')}<textarea dir="auto" rows={3} value={kb.content} onChange={(e) => setKb({ ...kb, content: e.target.value })} /></label>
          <p className="muted small">{t('agent.review.kbHelp')}</p>
        </div>
      )}
      {error && <p className="error">{error}</p>}
      <div className="actions">
        <button className="primary" disabled={busy || !reply.trim() || !item.customerMessage} onClick={teach}>{t('agent.review.teach')}</button>
        {kb
          ? <button className="primary" disabled={busy || !kb.title.trim() || !kb.content.trim()} onClick={addKnowledge}>{t('agent.review.kbSave')}</button>
          : <button disabled={busy} onClick={() => setKb({ title: item.customerMessage.slice(0, 60), content: reply })}>{t('agent.review.kbOpen')}</button>}
        <button className="link" disabled={busy} onClick={dismiss}>{t('agent.review.dismiss')}</button>
      </div>
    </div>
  );
}

// ---------------- Training examples ----------------

function Examples() {
  const { t, timeAgo } = useI18n();
  const [list, setList] = useState(null);
  const [form, setForm] = useState({ customerMessage: '', idealReply: '', category: '', channel: 'any' });
  const [editing, setEditing] = useState(null); // { id, customerMessage, idealReply }
  const [error, setError] = useState('');
  const load = () => api('/agent/examples').then(setList).catch((e) => setError(e.message));
  useEffect(() => { load(); }, []);

  async function run(fn) {
    setError('');
    try { await fn(); await load(); } catch (e) { setError(e.message); }
  }

  return (
    <>
      <p className="muted">{t('agent.examples.intro')}</p>
      <form className="card" onSubmit={(e) => {
        e.preventDefault();
        run(async () => { await api('/agent/examples', { method: 'POST', body: form }); setForm({ ...form, customerMessage: '', idealReply: '' }); });
      }}>
        <h3>{t('agent.examples.add')}</h3>
        <label>{t('agent.examples.customer')}<textarea dir="auto" rows={2} value={form.customerMessage} onChange={(e) => setForm({ ...form, customerMessage: e.target.value })} /></label>
        <label>{t('agent.examples.reply')}<textarea dir="auto" rows={3} value={form.idealReply} onChange={(e) => setForm({ ...form, idealReply: e.target.value })} /></label>
        <div className="inline two">
          <label>{t('agent.examples.category')}
            <select value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
              <option value="">{t('agent.examples.anyCategory')}</option>
              {CATEGORIES.map((c) => <option key={c} value={c}>{t(`category.${c}`)}</option>)}
            </select>
          </label>
          <label>{t('agent.examples.channel')}
            <select value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value })}>
              <option value="any">{t('agent.examples.anyChannel')}</option>
              <option value="email">{t('channel.email')}</option>
              <option value="whatsapp">{t('channel.whatsapp')}</option>
            </select>
          </label>
        </div>
        <button className="primary" disabled={form.customerMessage.trim().length < 2 || form.idealReply.trim().length < 2}>{t('agent.examples.save')}</button>
      </form>
      {error && <p className="error">{error}</p>}

      {!list ? <p className="muted">{t('common.loading')}</p>
        : list.length === 0 ? <p className="muted card">{t('agent.examples.empty')}</p>
          : list.map((ex) => (
            <div key={ex._id} className={`card example ${ex.active ? '' : 'inactive'}`}>
              {editing?.id === ex._id ? (
                <>
                  <label>{t('agent.examples.customer')}<textarea dir="auto" rows={2} value={editing.customerMessage} onChange={(e) => setEditing({ ...editing, customerMessage: e.target.value })} /></label>
                  <label>{t('agent.examples.reply')}<textarea dir="auto" rows={3} value={editing.idealReply} onChange={(e) => setEditing({ ...editing, idealReply: e.target.value })} /></label>
                  <div className="actions">
                    <button className="primary" onClick={() => run(async () => { await api(`/agent/examples/${ex._id}`, { method: 'PATCH', body: { customerMessage: editing.customerMessage, idealReply: editing.idealReply } }); setEditing(null); })}>{t('agent.examples.save')}</button>
                    <button onClick={() => setEditing(null)}>{t('common.cancel')}</button>
                  </div>
                </>
              ) : (
                <>
                  <div className="quote" dir="auto"><b>{ex.customerMessage}</b></div>
                  <div className="quote reply" dir="auto">{ex.preview ?? ex.idealReply}</div>
                  {ex.preview && <p className="muted small">{t('agent.examples.livePrices')}</p>}
                  <Flags flags={ex.flags} />
                  <div className="row">
                    <span className="pills muted small">
                      {ex.category && <CategoryPill category={ex.category} />}
                      {ex.channel !== 'any' && <ChannelPill channel={ex.channel} />}
                      <span>{t(`agent.source.${ex.source}`)}</span>
                      <span>· {t('agent.examples.uses', { n: ex.uses })}{ex.lastUsedAt ? ` · ${t('agent.examples.lastUsed', { time: timeAgo(ex.lastUsedAt) })}` : ''}</span>
                    </span>
                    <span className="actions">
                      <label className="check"><input type="checkbox" checked={ex.active} onChange={(e) => run(() => api(`/agent/examples/${ex._id}`, { method: 'PATCH', body: { active: e.target.checked } }))} />{t('agent.examples.active')}</label>
                      <button className="link" onClick={() => setEditing({ id: ex._id, customerMessage: ex.customerMessage, idealReply: ex.idealReply })}>{t('agent.examples.edit')}</button>
                      <button className="link danger" onClick={() => window.confirm(t('agent.examples.confirmDelete')) && run(() => api(`/agent/examples/${ex._id}`, { method: 'DELETE' }))}>{t('agent.examples.delete')}</button>
                    </span>
                  </div>
                </>
              )}
            </div>
          ))}
    </>
  );
}

/** What to check on this example: a near-duplicate, not used for a month, or a price that is not in the live list. */
function Flags({ flags = {} }) {
  const { t } = useI18n();
  const notes = [
    flags.duplicateOf && t('agent.flag.duplicate', { text: flags.duplicateOf.slice(0, 100) }),
    flags.unused && t('agent.flag.unused'),
    ...(flags.prices ?? []).map((p) => (p.item ? t('agent.flag.priceOf', p) : t('agent.flag.price', { said: p.said }))),
  ].filter(Boolean);
  if (!notes.length) return null;
  return <ul className="flags">{notes.map((n) => <li key={n} dir="auto">{n}</li>)}</ul>;
}

// ---------------- Try it ----------------

function TryIt({ onNavigate }) {
  const { t, languageName } = useI18n();
  const [text, setText] = useState('');
  const [channel, setChannel] = useState('whatsapp');
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [how, setHow] = useState(null);

  async function go(e) {
    e.preventDefault();
    setBusy(true); setError(''); setResult(null);
    try { setResult({ ...(await api('/agent/try', { method: 'POST', body: { text, channel } })), asked: { text, channel, count: 1, at: new Date() } }); } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  const a = result?.analysis;
  const decision = () => ({ ...result.how, message: result.asked, reply: a.reply ? { draft: a.reply, text: a.reply } : null });

  return (
    <>
      <p className="muted">{t('agent.try.intro')}</p>
      <form className="card" onSubmit={go}>
        <label>{t('agent.try.message')}<textarea dir="auto" rows={3} value={text} onChange={(e) => setText(e.target.value)} /></label>
        <div className="actions">
          <select value={channel} onChange={(e) => setChannel(e.target.value)} className="auto-width">
            <option value="whatsapp">{t('channel.whatsapp')}</option>
            <option value="email">{t('channel.email')}</option>
          </select>
          <button className="primary" disabled={busy || !text.trim()}>{busy ? t('common.loading') : t('agent.try.run')}</button>
        </div>
      </form>
      {error && <p className="error">{error}</p>}
      {a && (
        <div className="card result">
          <table>
            <tbody>
              <tr><td>{t('sim.type')}</td><td><CategoryPill category={a.category} /></td></tr>
              <tr><td>{t('sim.language')}</td><td>{languageName(a.language)}</td></tr>
              <tr><td>{t('agent.try.confidence')}</td><td>{pct(a.confidence)}</td></tr>
              <tr><td>{t('sim.decision')}</td><td className={`dec-${result.decision.action}`}><b>{t(`decision.${result.decision.action}`)}</b> · {result.decision.reason}</td></tr>
              {a.gap_question && <tr><td>{t('agent.review.gaps')}</td><td dir="auto">{a.gap_question}</td></tr>}
              {a.call.shadow && <tr><td>{t('ready.title')}</td><td>{t(a.call.shadow.agreed ? 'ready.try.agreed' : !a.call.shadow.sameCategory ? 'ready.try.category' : 'ready.try.source', { category: t(`category.${a.call.shadow.category}`) })}</td></tr>}
              <tr><td>{t('agent.try.examples')}</td><td>
                {result.examples.length === 0 ? <span className="muted">{t('agent.none')}</span>
                  : <ul className="plain">{result.examples.map((x) => <li key={x.id}>{pct(x.score)} · <span dir="auto">{x.customerMessage}</span></li>)}</ul>}
              </td></tr>
            </tbody>
          </table>
          <h4>{t('sim.reply')}</h4>
          <pre dir="auto">{a.reply || '—'}</pre>
          <button onClick={() => setHow(decision())}>{t('how.open')}</button>
          {how && <DecisionPanel decision={how} onClose={() => setHow(null)} onNavigate={onNavigate} />}
        </div>
      )}
    </>
  );
}
