import { useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import { useI18n } from '../i18n/context.js';

const EMPTY = { title: '', content: '', tags: '', active: true, section: '', handoff: false };
const LIVE = 'website-prices'; // knowledge item rebuilt from the booking system's price list

const priceText = (item) => (item.rate > 0 ? `$${Number.isInteger(item.rate) ? item.rate : item.rate.toFixed(2)}${item.unit ? ` ${item.unit}` : ''}` : null);

/** newFact: { title, gapIds } when a decision asked for a missing fact. Saving it also closes those questions. */
export default function Knowledge({ initialQuery = '', newFact = null }) {
  const { t } = useI18n();
  const [items, setItems] = useState([]);
  const [prices, setPrices] = useState(null);
  const [conflicts, setConflicts] = useState([]); // where the website contradicts itself
  const [form, setForm] = useState({ ...EMPTY, title: newFact?.title ?? '' });
  const [gapIds, setGapIds] = useState(newFact?.gapIds ?? []);
  const [editing, setEditing] = useState(null); // { id, live }
  const [error, setError] = useState('');
  const contentRef = useRef(null);
  const [query, setQuery] = useState(initialQuery);
  const [section, setSection] = useState(''); // '' = all sections

  const sections = useMemo(() => [...new Set(items.map((k) => k.section).filter(Boolean))].sort(), [items]);
  const shown = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter((k) => (!section || k.section === section)
      && words.every((w) => [k.title, k.content, k.preview, ...(k.tags || [])].some((f) => String(f || '').toLowerCase().includes(w))));
  }, [items, query, section]);

  const load = () => api('/knowledge').then(setItems).catch((e) => setError(e.message));
  const loadPrices = () => api('/knowledge/prices').then(setPrices).catch(() => setPrices(null));
  useEffect(() => { load(); loadPrices(); api('/knowledge/conflicts').then(setConflicts).catch(() => {}); if (newFact) contentRef.current?.focus(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function save(e) {
    e.preventDefault(); setError('');
    const body = { ...form, tags: form.tags.split(',').map((x) => x.trim()).filter(Boolean) };
    try {
      await api(editing ? `/knowledge/${editing.id}` : '/knowledge', { method: editing ? 'PUT' : 'POST', body });
      setForm(EMPTY); setEditing(null); load();
      if (!editing && gapIds.length) { await api('/agent/gaps/close', { method: 'POST', body: { ids: gapIds, status: 'added' } }); setGapIds([]); }
    } catch (err) { setError(err.message); }
  }
  function edit(item) {
    setGapIds([]); // the new fact was given up
    setEditing({ id: item._id, live: item.source === LIVE });
    setForm({ title: item.title, content: item.content, tags: (item.tags || []).join(', '), active: item.active, section: item.section || '', handoff: Boolean(item.handoff) });
  }
  async function remove(id) { if (confirm(t('kb.confirmDelete'))) { await api(`/knowledge/${id}`, { method: 'DELETE' }); load(); } }

  /** Put a price code where the cursor is in the content box. */
  function insertCode(code) {
    const el = contentRef.current;
    if (!el || editing?.live) return;
    const at = el.selectionStart ?? form.content.length;
    const content = form.content.slice(0, at) + code + form.content.slice(el.selectionEnd ?? at);
    setForm({ ...form, content });
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(at + code.length, at + code.length); });
  }

  return (
    <div>
      <h2>{t('kb.title')}</h2>
      <p className="muted">{t('kb.intro')}</p>
      <p className="muted small">🌐 {t('kb.multilingual')}</p>
      {prices?.enabled && <LivePrices prices={prices} onSynced={(s) => { setPrices(s); load(); }} onInsert={insertCode} />}
      {conflicts.length > 0 && (
        <details className="card conflicts">
          <summary>{t('kb.conflicts.title', { n: conflicts.length })}</summary>
          <p className="muted small">{t('kb.conflicts.help')}</p>
          <ul>{conflicts.map((c) => <li key={c} dir="auto">{c}</li>)}</ul>
        </details>
      )}
      <div className="grid2">
        <form className="card" onSubmit={save}>
          <h3>{editing ? t('kb.editItem') : t('kb.addItem')}</h3>
          {!editing && gapIds.length > 0 && <p className="live-note small">{t('kb.fromGap')}</p>}
          {editing?.live && <p className="live-note small">{t('kb.live.editNote')}</p>}
          <label>{t('kb.fieldTitle')}<input dir="auto" value={form.title} disabled={editing?.live} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder={t('kb.titlePlaceholder')} /></label>
          <label>{t('kb.fieldContent')}<textarea ref={contentRef} dir="auto" rows={editing?.live ? 10 : 6} value={form.content} disabled={editing?.live} onChange={(e) => setForm({ ...form, content: e.target.value })} placeholder={t('kb.contentPlaceholder')} /></label>
          {prices?.items?.length > 0 && !editing?.live && <p className="muted small">{t('kb.live.tokenHint', { example: '{{price:id}}' })}</p>}
          <label>{t('kb.fieldTags')}<input value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} placeholder={t('kb.tagsPlaceholder')} /></label>
          <label>{t('kb.fieldSection')}<input list="kb-sections" value={form.section} disabled={editing?.live} onChange={(e) => setForm({ ...form, section: e.target.value })} placeholder={t('kb.sectionPlaceholder')} /></label>
          <datalist id="kb-sections">{sections.map((name) => <option key={name} value={name} />)}</datalist>
          {!editing?.live && (
            <label className="check"><input type="checkbox" checked={form.handoff} onChange={(e) => setForm({ ...form, handoff: e.target.checked })} /> {t('kb.handoff')}</label>
          )}
          {!editing?.live && <p className="muted small">{t('kb.handoffHelp')}</p>}
          <label className="check"><input type="checkbox" checked={form.active} onChange={(e) => setForm({ ...form, active: e.target.checked })} /> {t('kb.active')}</label>
          {error && <p className="error">{error}</p>}
          <div className="actions">
            <button className="primary">{editing ? t('kb.saveChanges') : t('kb.add')}</button>
            {editing && <button type="button" onClick={() => { setEditing(null); setForm(EMPTY); setError(''); }}>{t('common.cancel')}</button>}
          </div>
        </form>
        <div className="kb-list">
          <div className="card kb-filter">
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('kb.search')} aria-label={t('kb.search')} />
            {sections.length > 0 && (
              <select value={section} onChange={(e) => setSection(e.target.value)} aria-label={t('kb.fieldSection')}>
                <option value="">{t('kb.allSections')}</option>
                {sections.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            )}
            <span className="muted small">{t('kb.count', { shown: shown.length, total: items.length })}</span>
          </div>
          {shown.length === 0 && <p className="muted">{t('kb.noMatch')}</p>}
          {shown.map((k) => (
            <div key={k._id} className={`card kb ${k.active ? '' : 'inactive'} ${k.source === LIVE ? 'live' : ''}`}>
              <div className="row">
                <b dir="auto">{k.title}</b>
                <span><button className="link" onClick={() => edit(k)}>{t('kb.edit')}</button>{k.source !== LIVE && <> · <button className="link danger" onClick={() => remove(k._id)}>{t('kb.delete')}</button></>}</span>
              </div>
              {(k.source === LIVE || k.section || k.handoff) && (
                <div className="pills kb-meta">
                  {k.source === LIVE && <span className="pill live-pill">{t('kb.live.badge')}</span>}
                  {k.section && <span className="pill section-pill">{k.section}</span>}
                  {k.handoff && <span className="pill handoff-pill" title={t('kb.handoffHelp')}>{t('kb.handoffBadge')}</span>}
                </div>
              )}
              <p dir="auto" className="kb-text">{k.preview ?? k.content}</p>
              {k.preview && <p className="muted small">{t('kb.live.previewNote')}</p>}
              <div className="pills">{(k.tags || []).map((tag) => <span key={tag} className="pill">{tag}</span>)}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Live prices from the booking system: last sync, "Sync now", and the price codes the team can use. */
function LivePrices({ prices, onSynced, onInsert }) {
  const { t, timeAgo } = useI18n();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  async function syncNow() {
    setBusy(true);
    try { onSynced(await api('/knowledge/prices/sync', { method: 'POST' })); } finally { setBusy(false); }
  }

  const host = (() => { try { return new URL(prices.url).host; } catch { return prices.url; } })();
  return (
    <div className="card live-prices">
      <div className="row">
        <div>
          <h3>{t('kb.live.title')}</h3>
          <p className="muted small">
            {prices.fetchedAt ? t('kb.live.synced', { time: timeAgo(prices.fetchedAt), n: prices.items.length, host }) : t('kb.live.never', { host })}
            {' · '}{t('kb.live.every', { n: prices.everyMinutes })}
          </p>
          {prices.error && <p className="error small">{t('kb.live.error', { error: prices.error })}</p>}
        </div>
        <span className="actions">
          <button type="button" onClick={() => setOpen(!open)}>{open ? t('kb.live.hide') : t('kb.live.show')}</button>
          <button type="button" className="primary" disabled={busy} onClick={syncNow}>{busy ? t('kb.live.syncing') : t('kb.live.syncNow')}</button>
        </span>
      </div>
      {open && (
        <>
          <p className="muted small">{t('kb.live.codesHelp')}</p>
          <div className="price-table-wrap">
            <table className="price-table">
            <thead><tr><th>{t('kb.live.package')}</th><th>{t('kb.live.price')}</th><th>{t('kb.live.code')}</th></tr></thead>
            <tbody>
              {prices.items.map((p) => (
                <tr key={p.id}>
                  <td><b>{p.name}</b> <span className="muted small">{p.category}</span></td>
                  <td>{priceText(p) ?? <span className="muted">{t('kb.live.onRequest')}</span>}</td>
                  <td><button type="button" className="link" title={t('kb.live.insert')} onClick={() => onInsert(`{{price:${p.id}}}`)}><code>{`{{price:${p.id}}}`}</code></button></td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </>
      )}
    </div>
  );
}
