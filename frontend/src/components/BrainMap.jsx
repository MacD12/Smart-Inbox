import { useState } from 'react';
import { Brain as BrainIcon, GraduationCap } from 'lucide-react';
import { useI18n } from '../i18n/context.js';

const W = 1100;
const CX = W / 2;
const ROW = 56;
const MAX_NODES = 16;
const cut = (s, n = 44) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/**
 * The agent's knowledge as a map: topics on both sides of the brain, bigger dot = more facts, pulsing ring = something new.
 * "Show list" gives the same numbers as bars; small screens always get the list.
 */
export default function BrainMap({ topics, totals, days }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(null); // topic name
  const [list, setList] = useState(false);
  if (!topics.length) return <p className="muted">{t('brain.map.empty')}</p>;

  const named = topics.map((x) => ({ ...x, label: x.name || t('brain.map.noTopic') }));
  const nodes = named.length <= MAX_NODES ? named : [...named.slice(0, MAX_NODES - 1), fold(named.slice(MAX_NODES - 1), t('brain.map.other'))];
  const selected = [...nodes, ...named].find((x) => x.name === open);
  const toggle = (name) => setOpen(open === name ? null : name);
  const max = Math.max(...nodes.map((x) => x.total));

  // Topics alternate left and right, biggest first, so both sides carry the same weight.
  const sides = [nodes.filter((_, i) => i % 2 === 0), nodes.filter((_, i) => i % 2 === 1)];
  const rows = Math.max(sides[0].length, 6);
  const H = rows * ROW + 24;
  const CY = H / 2;
  const placed = sides.flatMap((side, s) => side.map((x, i) => {
    const y = CY + (i - (side.length - 1) / 2) * ROW;
    const bend = Math.sqrt(Math.max(0, 1 - ((y - CY) / (H / 2)) ** 2)); // the middle rows sit further out
    const out = 178 + 48 * bend;
    return { ...x, y, x: s ? CX + out : CX - out, dir: s ? 1 : -1, r: 7 + 12 * Math.sqrt(x.total / max) };
  }));

  return (
    <div className={`brain-map ${list ? 'as-list' : ''}`}>
      <div className="viz map-legend">
        <div className="legend">
          <span><i className="dot k" />{t('brain.map.legendTopic')}</span>
          <span><i className="dot fresh" />{t('brain.map.legendNew', { days })}</span>
          <span><i className="dot tr" />{t('brain.tile.training')}</span>
          <button className="link map-toggle" onClick={() => setList(!list)}>{list ? t('brain.map.showMap') : t('brain.map.showList')}</button>
        </div>
      </div>

      <svg className="map" viewBox={`0 0 ${W} ${H}`} role="group" aria-label={t('brain.map.title')}>
        {placed.map((n) => (
          <path key={n.name} className={`link-line ${n.fresh ? 'fresh' : ''} ${open === n.name ? 'on' : ''}`}
            d={`M ${CX} ${CY} C ${CX + n.dir * 120} ${CY}, ${n.x - n.dir * 110} ${n.y}, ${n.x} ${n.y}`} />
        ))}
        <path className="link-line" d={`M ${CX} ${CY} L ${CX} ${H - 52}`} />

        <circle className="core-halo" cx={CX} cy={CY} r="84" />
        <circle className="core" cx={CX} cy={CY} r="66" />
        <BrainIcon x={CX - 15} y={CY - 46} width="30" height="30" color="#fff" aria-hidden="true" />
        <text className="core-n" x={CX} y={CY + 16}>{totals.knowledge}</text>
        <text className="core-l" x={CX} y={CY + 36}>{t('brain.map.facts')}</text>

        <circle className="train" cx={CX} cy={H - 52} r="20" />
        <GraduationCap x={CX - 10} y={H - 62} width="20" height="20" color="#1b1206" aria-hidden="true" />
        <text className="node-l mid" x={CX} y={H - 14}>{t('brain.map.training', { n: totals.training })}</text>

        {placed.map((n) => {
          const tx = n.x + n.dir * (n.r + 12);
          const anchor = n.dir > 0 ? 'start' : 'end';
          const note = [t('brain.map.count', { n: n.total }), n.fresh > 0 && t('brain.map.new', { n: n.fresh }), n.missing > 0 && t('brain.map.missing', { n: n.missing })].filter(Boolean).join(' · ');
          return (
            <g key={n.name} className={`node ${open === n.name ? 'on' : ''}`} role="button" tabIndex={0} aria-pressed={open === n.name} aria-label={`${n.label}: ${note}`}
              onClick={() => toggle(n.name)}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(n.name); } }}>
              <title>{`${n.label}: ${note}`}</title>
              <rect className="hit" x={n.dir > 0 ? n.x - 24 : 0} y={n.y - ROW / 2 + 2} width={n.dir > 0 ? W - n.x + 24 : n.x + 24} height={ROW - 4} rx="10" />
              {n.fresh > 0 && <circle className="ring" cx={n.x} cy={n.y} r={n.r + 4} />}
              <circle className="topic" cx={n.x} cy={n.y} r={n.r} />
              <text className="node-l" x={tx} y={n.y - 2} textAnchor={anchor}>{cut(n.label)}</text>
              <text className="node-s" x={tx} y={n.y + 15} textAnchor={anchor}>{note}</text>
            </g>
          );
        })}
      </svg>

      <div className="topic-bars">
        {named.map((x) => (
          <button key={x.name} className={open === x.name ? 'on' : ''} aria-pressed={open === x.name} onClick={() => toggle(x.name)}>
            <span>{x.label}</span>
            <span className="topic-bar"><i style={{ width: `${(x.total / Math.max(...named.map((y) => y.total))) * 100}%` }} /></span>
            <b>{x.total}</b>
            <small className="muted">{x.fresh > 0 ? t('brain.map.new', { n: x.fresh }) : ''}</small>
          </button>
        ))}
      </div>

      {selected ? (
        <div className="topic-items">
          <div className="row"><h4>{selected.label}</h4><button className="link" onClick={() => setOpen(null)}>{t('brain.map.close')}</button></div>
          <ul>
            {selected.items.map((i) => (
              <li key={i.id}>
                <span dir="auto">{i.title}</span>
                {i.fresh && <span className="pill tag-new">{t('brain.map.tagNew')}</span>}
                {i.missing && <span className="pill handoff-pill">{t('brain.map.tagMissing')}</span>}
              </li>
            ))}
          </ul>
        </div>
      ) : <p className="muted small map-hint">{t('brain.map.hint')}</p>}
    </div>
  );
}

function fold(rest, label) {
  const sum = (key) => rest.reduce((s, x) => s + x[key], 0);
  return { name: '\u0000other', label, total: sum('total'), fresh: sum('fresh'), missing: sum('missing'), items: rest.flatMap((x) => x.items) };
}
