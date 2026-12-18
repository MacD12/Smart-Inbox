import { useCallback, useEffect, useState } from 'react';
import { BookOpen, Brain as BrainIcon, CircleHelp, Eye, GraduationCap, Printer, Sparkles, ThumbsUp, X } from 'lucide-react';
import { api } from '../api.js';
import { useI18n } from '../i18n/context.js';
import BrainMap from '../components/BrainMap.jsx';
import GrowthChart from '../components/GrowthChart.jsx';
import Ideas from '../components/Ideas.jsx';

const pct = (x) => (x == null ? '—' : `${Math.round(x * 100)}%`);
const MISSING_SHOWN = 8;

/**
 * AI brain: what the agent knows, what it learned lately, and ideas to improve it.
 * present = client view: full width, read only, and without words copied from customers' messages.
 */
export default function Brain({ tick, present, onPresent, onNavigate }) {
  const { t } = useI18n();
  const [days, setDays] = useState(30);
  const [b, setB] = useState(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    setBusy(true);
    return api(`/brain?days=${days}`).then((data) => { setB(data); setError(''); }).catch((e) => setError(e.message)).finally(() => setBusy(false));
  }, [days]);
  useEffect(() => { load(); }, [load, tick]);

  useEffect(() => {
    if (!present) return undefined;
    const onKey = (e) => e.key === 'Escape' && onPresent(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [present, onPresent]);

  if (!b) return <p className={error ? 'error' : 'muted'}>{error || t('common.loading')}</p>;
  const n = b.totals;

  return (
    <div className={`agent brain ${present ? 'client' : ''}`}>
      <header className="brain-head">
        <div>
          <h2>{present ? t('brain.clientTitle', { business: b.businessName }) : t('brain.title')}</h2>
          <p className="muted">{t('brain.intro')}</p>
        </div>
        <div className="brain-tools">
          <div className="segmented" role="group" aria-label={t('agent.period')}>
            {[7, 30, 90].map((d) => <button key={d} className={days === d ? 'active' : ''} aria-pressed={days === d} onClick={() => setDays(d)}>{t('agent.days', { n: d })}</button>)}
          </div>
          {present ? (
            <>
              <button className="with-icon" onClick={() => window.print()}><Printer size={16} />{t('brain.print')}</button>
              <button className="with-icon" onClick={() => onPresent(false)}><X size={16} />{t('brain.exitClient')}</button>
            </>
          ) : <button className="with-icon" title={t('brain.clientHelp')} onClick={() => onPresent(true)}><Eye size={16} />{t('brain.clientView')}</button>}
        </div>
      </header>
      {error && <p className="error">{error}</p>}

      <div className={busy ? 'refreshing' : ''}>
        <div className="brain-tiles">
          <Tile Icon={BookOpen} label={t('brain.tile.knowledge')} value={n.knowledge} note={t('brain.tile.new', { n: n.newKnowledge, days })} />
          <Tile Icon={GraduationCap} label={t('brain.tile.training')} value={n.training} note={t('brain.tile.trainingNote', { n: n.newTraining, uses: n.trainingUses })} />
          <Tile Icon={ThumbsUp} label={t('brain.tile.accepted')} value={pct(b.accepted.rate)} note={<Change of={b.accepted} days={days} />} />
          <Tile Icon={CircleHelp} label={t('brain.tile.missing')} value={n.missing} note={t('brain.tile.missingNote')} />
        </div>

        <section className="card">
          <div className="row brain-map-head">
            <h3>{t('brain.map.title')}</h3>
            <span className={`state ${b.ai.demo ? 'idle' : b.ai.lastError ? 'bad' : 'good'}`} title={present ? undefined : b.ai.lastError || undefined}>
              {b.ai.demo ? t('brain.ai.demo') : b.ai.lastError ? t('brain.ai.problem') : t('brain.ai.on', { model: b.ai.model })}
            </span>
          </div>
          <p className="muted small">{t('brain.map.help')}</p>
          <BrainMap topics={b.topics} totals={n} days={days} />
        </section>

        <div className="grid2">
          <section className="card">
            <h3>{t('brain.growth.knowledge')}</h3>
            <GrowthChart data={b.growth} field="knowledge" added="newKnowledge" slot={1} label={t('brain.tile.knowledge')} />
          </section>
          <section className="card">
            <h3>{t('brain.growth.training')}</h3>
            <GrowthChart data={b.growth} field="training" added="newTraining" slot={2} label={t('brain.tile.training')} />
          </section>
        </div>

        <div className="grid2">
          <section className="card">
            <h3>{t('brain.learned.title', { days })}</h3>
            <Learned items={b.learned} totals={n} present={present} />
          </section>
          <div>
            <section className="card">
              <h3>{t('brain.skills.title')}</h3>
              <p className="muted small">{t('brain.skills.help')}</p>
              <Skills rows={b.skills} />
              {!present && b.toReview > 0 && (
                <p className="brain-next">{t('brain.skills.toReview', { n: b.toReview })} <button className="link" onClick={() => onNavigate('agent', { tab: 'improve' })}>{t('agent.suggest.go')}</button></p>
              )}
            </section>
            <section className="card">
              <h3>{t('brain.missing.title')}</h3>
              <p className="muted small">{t('brain.missing.help')}</p>
              <Missing items={b.missing} present={present} onAnswer={(title) => onNavigate('knowledge', { query: title })} />
            </section>
          </div>
        </div>
      </div>

      <Ideas present={present} days={days} ai={b.ai} onLearned={load} onNavigate={onNavigate} />
    </div>
  );
}

function Tile({ Icon, label, value, note }) {
  return (
    <div className="kpi brain-tile">
      <span className="brain-tile-label"><Icon size={16} aria-hidden="true" />{label}</span>
      <b>{value}</b>
      <small className="muted">{note}</small>
    </div>
  );
}

/** "+8 points" against the period before, in words as well as colour. Nothing is claimed without earlier data. */
function Change({ of, days }) {
  const { t } = useI18n();
  if (!of.reviewed) return t('brain.change.none');
  const checked = t('brain.change.checked', { n: of.reviewed });
  if (of.change == null) return checked;
  const key = of.change > 0 ? 'up' : of.change < 0 ? 'down' : 'same';
  return <>{checked} · <span className={key === 'up' ? 'ok' : key === 'down' ? 'warn' : ''}>{t(`brain.change.${key}`, { n: Math.abs(of.change), days })}</span></>;
}

function Learned({ items, totals, present }) {
  const { t, timeAgo } = useI18n();
  if (!items.length) return <p className="muted">{t('brain.learned.empty')}</p>;
  const more = totals.newKnowledge + totals.newTraining - items.length;
  return (
    <>
      <ul className="learned">
        {items.map((x) => {
          // Lessons made from real messages quote a customer: never shown in client view.
          const hidden = present && x.type === 'training' && x.source !== 'manual';
          const Icon = x.type === 'training' ? GraduationCap : BookOpen;
          return (
            <li key={`${x.type}-${x.id}`}>
              <span className={`learned-icon ${x.type}`}><Icon size={16} aria-hidden="true" /></span>
              <div>
                <b dir="auto">{hidden ? t('brain.learned.hidden') : x.title}</b>
                {!hidden && !present && <p dir="auto" className="muted small">{x.text}</p>}
                <small className="muted">
                  {t(`brain.learned.${x.type}`)}
                  {x.type === 'training' ? ` · ${t(`agent.source.${x.source}`)}` : x.topic && ` · ${x.topic}`}
                  {' · '}{timeAgo(x.createdAt)}
                </small>
              </div>
            </li>
          );
        })}
      </ul>
      {more > 0 && <p className="muted small">{t('brain.learned.more', { n: more })}</p>}
    </>
  );
}

function Skills({ rows }) {
  const { t } = useI18n();
  if (!rows.length) return <p className="muted">{t('brain.skills.empty')}</p>;
  return (
    <div className="hbars">
      {rows.map((s) => (
        <div key={s.key} className="hbar-row">
          <span className="hbar-label">
            {t(`category.${s.key}`)}
            <small className="muted"> · {t('agent.calib.reviewed', { n: s.reviewed })}{s.change != null && s.change !== 0 && ` · ${t(`brain.skills.${s.change > 0 ? 'up' : 'down'}`, { n: Math.abs(s.change) })}`}</small>
          </span>
          <span className="hbar-track meter">
            <span className="meter-track"><span className="meter-fill" style={{ width: `${s.rate * 100}%` }} /></span>
            <span className="hbar-value">{pct(s.rate)}</span>
          </span>
        </div>
      ))}
    </div>
  );
}

function Missing({ items, present, onAnswer }) {
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  if (!items.length) return <p className="muted">{t('brain.missing.empty')}</p>;
  const shown = all ? items : items.slice(0, MISSING_SHOWN);
  return (
    <>
      <ul className="missing">
        {shown.map((x) => (
          <li key={x.id}>
            <span dir="auto">{x.title}{x.topic && <small className="muted">{x.topic}</small>}</span>
            {!present && <button className="link" onClick={() => onAnswer(x.title)}>{t('brain.missing.answer')}</button>}
          </li>
        ))}
      </ul>
      {items.length > MISSING_SHOWN && <button className="link" onClick={() => setAll(!all)}>{all ? t('brain.showLess') : t('brain.showAll', { n: items.length })}</button>}
    </>
  );
}

/** Dashboard card: the brain in one line, with a way in. */
export function BrainSummary({ tick, onOpen }) {
  const { t } = useI18n();
  const [b, setB] = useState(null);
  useEffect(() => { api('/brain?days=7').then(setB).catch(() => {}); }, [tick]);
  if (!b) return null;
  const n = b.totals;
  const facts = [['brain.tile.knowledge', n.knowledge], ['brain.tile.training', n.training], ['brain.card.new', n.newKnowledge + n.newTraining], ['brain.tile.missing', n.missing], ['brain.card.ideas', b.openIdeas]];
  return (
    <section className="card brain-card">
      <span className="brain-card-icon"><BrainIcon size={26} aria-hidden="true" /></span>
      <h3>{t('brain.title')}</h3>
      <dl>{facts.map(([key, value]) => <div key={key}><dt>{t(key)}</dt><dd>{value}</dd></div>)}</dl>
      <button className="primary with-icon" onClick={onOpen}><Sparkles size={16} />{t('brain.card.open')}</button>
    </section>
  );
}
