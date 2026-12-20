/**
 * Branded email layout: wraps a reply (plain text, as written by the AI or a person) in the
 * business's header, signature and footer, as both HTML and plain text.
 * The reply stored in the inbox stays plain; the branding is added only when the email is sent,
 * so every email looks the same whoever wrote it.
 *
 * The plain text may use a few simple conventions, which become a clear layout in the HTML:
 *   SURF + STAY (minimum 3 nights)       a section heading: a line in CAPITALS (lower case only in brackets)
 *   - SURF RELAX: $55 per night          a list item; "Name: price" becomes a package card with a price badge
 *     Surf, relax and explore            an indented line under an item: its description
 *     1 lesson a day · Breakfast         ...and a line with " · " or "; " becomes a ✓ feature list
 *   **words**                            bold
 */

const SIGN_OFFS = {
  de: 'Viele Grüße',
  si: 'සුභ පැතුම් සමඟ,',
  ta: 'அன்புடன்,',
};
const BOOK_LABELS = {
  en: 'View packages and book online',
  de: 'Pakete ansehen und online buchen',
  si: 'පැකේජ බලා online වෙන්කරවා ගන්න',
  ta: 'தொகுப்புகளைப் பார்த்து ஆன்லைனில் முன்பதிவு செய்யுங்கள்',
};

// A sign-off written into the reply itself ("Best regards,\nX team") is removed: the signature adds one.
const SIGN_OFF_LINE = /^(best|kind|warm|warmest)?\s*regards,?$|^(many )?thanks,?$|^thank you,?$|^cheers,?$|^sincerely,?$|^yours sincerely,?$|^(viele|liebe|beste|herzliche|sonnige|schöne) grüße,?$|^mit freundlichen grüßen,?$|^(lg|vg),?$|^සුභ පැතුම් සමඟ,?$|^அன்புடன்,?$/i;

export function stripSignOff(body = '') {
  const lines = body.replace(/\s+$/, '').split('\n');
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 3); i -= 1) {
    if (SIGN_OFF_LINE.test(lines[i].trim())) {
      const tail = lines.slice(i + 1).join(' ').trim();
      if (tail.length <= 60) return lines.slice(0, i).join('\n').replace(/\s+$/, '');
    }
  }
  return lines.join('\n');
}

const esc = (s = '') => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const safeColor = (c, fallback) => (/^#[0-9a-f]{6}$/i.test(c || '') ? c : fallback);
const safeUrl = (u) => (/^https:\/\/[^\s"<>]+$/i.test(u || '') ? u : '');
const webUrl = (u) => (!u ? '' : /^https?:\/\//i.test(u) ? u : `https://${u}`);
const webLabel = (u) => u.replace(/^https?:\/\//i, '').replace(/\/$/, '');
const instagramUrl = (h) => (!h ? '' : /^https?:\/\//i.test(h) ? h : `https://www.instagram.com/${h.replace(/^@/, '')}/`);
const waUrl = (phone) => { const d = String(phone || '').replace(/\D/g, ''); return d.length >= 8 ? `https://wa.me/${d}` : ''; };
const stripBold = (s) => s.replace(/\*\*([^*\n]+)\*\*/g, '$1');

/** A colour mixed with white: tint('#005ba9', 0.92) is a very light blue for backgrounds. */
function tint(hex, amount) {
  const n = parseInt(hex.slice(1), 16);
  const mix = (c) => Math.round(c + (255 - c) * amount).toString(16).padStart(2, '0');
  return `#${mix(n >> 16)}${mix((n >> 8) & 255)}${mix(n & 255)}`;
}

// ---------------------------------------------------------------------------
// Reading the reply text into blocks
// ---------------------------------------------------------------------------

/** "SURF + STAY (minimum 3 nights):" -> { title: 'SURF + STAY', note: 'minimum 3 nights' }. Only Latin capitals count. */
function headingOf(line) {
  const m = line.match(/^([A-Z0-9ÄÖÜ][A-Z0-9ÄÖÜ +&/'’.,·!–—-]{1,58}?)\s*(?:\(([^()]{1,60})\))?\s*:?$/);
  if (!m || !/[A-ZÄÖÜ]{3}/.test(m[1])) return null;
  return { title: m[1].trim().replace(/[:,]$/, ''), note: m[2]?.trim() || '' };
}

const ITEM = /^\s{0,3}(?:[-•*–]|(\d{1,2})[.)])\s+(.+)$/;
const PRICE = /^((?:(?:from|ab)\s+)?(?:[$€£]\s?|(?:USD|EUR|LKR|Rs\.?)\s?)\d[\d,]*(?:\.\d+)?|(?:(?:from|ab)\s+)?\d[\d,]*(?:\.\d+)?\s?(?:USD|EUR|LKR|€))(.*)$/i;
const ON_REQUEST = /^(price on request|on request|free|preis auf anfrage|auf anfrage|kostenlos)\b(.*)$/i;

/** "SURF RELAX: $55 per night (1 lesson a day)" -> name, amount, unit and any extra details. */
function priceItem(text) {
  const m = text.match(/^(.{2,70}?):\s+(.+)$/);
  if (!m) return null;
  const value = m[2].trim();
  const p = value.match(PRICE) || value.match(ON_REQUEST);
  if (!p) return null;
  let rest = p[2] || '';
  // The unit runs to the first bracket or full stop: " per night (1 lesson a day)" / " per day. Two lessons a day."
  const cut = rest.search(/\s\(|\.\s|\.$|;\s/);
  const unit = (cut < 0 ? rest : rest.slice(0, cut)).trim().replace(/[.,;]$/, '');
  rest = cut < 0 ? '' : rest.slice(cut).trim().replace(/^[.;]\s*/, '');
  const extra = [];
  const bracket = rest.match(/^\(([^()]+)\)\.?\s*(.*)$/);
  if (bracket) { extra.push(bracket[1]); rest = bracket[2]; }
  if (rest) extra.push(rest.replace(/\.$/, ''));
  const onRequest = ON_REQUEST.test(value);
  return { name: m[1].trim(), amount: onRequest ? p[1].trim() : p[1].replace(/([$€£])\s+(?=\d)/g, '$1').trim(), unit, onRequest, extra };
}

/** Text -> blocks: text paragraphs, headings, and lists (whose items may carry indented detail lines). */
export function parseBlocks(text) {
  const blocks = [];
  for (const para of text.trim().split(/\n\s*\n/)) {
    let list = null;
    let lines = [];
    const flush = () => { if (lines.length) blocks.push({ type: 'text', lines }); lines = []; };
    for (const raw of para.split('\n')) {
      const line = raw.replace(/\s+$/, '');
      if (!line.trim()) continue;
      const item = line.match(ITEM);
      if (item) {
        flush();
        if (!list) { list = { type: 'list', ordered: Boolean(item[1]), items: [] }; blocks.push(list); }
        list.items.push({ text: item[2].trim(), details: [] });
        continue;
      }
      if (list && /^\s{2,}\S/.test(line)) { list.items.at(-1).details.push(line.trim()); continue; }
      const heading = headingOf(line.trim());
      if (heading) { flush(); list = null; blocks.push({ type: 'heading', ...heading }); continue; }
      list = null;
      lines.push(line.trim());
    }
    flush();
    if (blocks.length) blocks.at(-1).endsParagraph = true;
  }
  return blocks;
}

// ---------------------------------------------------------------------------
// Blocks -> HTML (tables and inline styles: the only thing every mail app understands)
// ---------------------------------------------------------------------------

const INK = '#1c1a17';
const MUTED = '#77716a';
const LINE = '#ebe6dd';

function renderBlocks(blocks, b) {
  const link = (href, label) => `<a href="${esc(href)}" style="color:${b.brandColor};text-decoration:underline;">${label}</a>`;
  const inline = (s) => esc(s)
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(
      /(https?:\/\/[^\s<]+[^\s<.,;:!?)])|(www\.[^\s<]+[^\s<.,;:!?)])|([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/gi,
      (m, url, www, mail) => (url ? link(m, m) : www ? link(`https://${m}`, m) : link(`mailto:${mail}`, m)),
    );
  const soft = tint(b.brandColor, 0.93);

  /** One detail line: a ✓ list when it holds several features, else a short description. */
  const detail = (d) => {
    const parts = d.split(/\s+·\s+|;\s+/).map((x) => x.trim().replace(/\.$/, '')).filter(Boolean);
    if (parts.length < 2) return `<div style="font-size:13px;line-height:1.5;color:${MUTED};padding-top:3px;">${inline(d)}</div>`;
    return `<div style="font-size:13px;line-height:1.5;color:#3d3934;padding-top:6px;">${parts.map((x) => (
      `<span style="display:inline-block;margin:0 14px 4px 0;"><span style="color:${b.accentColor};font-weight:700;">&#10003;</span>&nbsp;${inline(x)}</span>`
    )).join('')}</div>`;
  };

  const priceCell = (p) => (p.onRequest
    ? `<div style="font-size:12px;font-weight:700;color:${b.brandColor};background:${soft};border-radius:999px;padding:4px 10px;display:inline-block;">${esc(p.amount.replace(/^price on request$/i, 'On request'))}</div>`
    : `<div style="font-size:20px;line-height:1.1;font-weight:800;color:${b.accentColor};">${esc(p.amount)}</div>${p.unit ? `<div style="font-size:11px;color:${MUTED};padding-top:3px;">${esc(p.unit)}</div>` : ''}`);

  const card = (item, p, first) => `<tr><td style="padding:14px 16px;${first ? '' : `border-top:1px solid ${LINE};`}">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
    <td valign="top" style="font-size:15px;line-height:1.35;color:${INK};">
      <div style="font-weight:700;letter-spacing:0.3px;">${inline(p.name)}</div>
      ${[...p.extra, ...item.details].map(detail).join('')}
    </td>
    <td valign="top" align="right" style="width:92px;padding-left:12px;white-space:nowrap;text-align:right;">${priceCell(p)}</td>
  </tr></table>
</td></tr>`;

  const sectionTop = (h) => (h ? `<tr><td style="background:${soft};padding:10px 16px;border-bottom:1px solid ${LINE};">
  <span style="font-size:12px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:${b.brandColor};">${inline(h.title)}</span>${h.note ? `<span style="font-size:12px;color:${MUTED};">&nbsp;&middot;&nbsp;${inline(h.note)}</span>` : ''}
</td></tr>` : '');

  const box = (inner) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${LINE};border-radius:10px;border-collapse:separate;margin:4px 0 18px 0;background:#ffffff;">${inner}</table>`;

  const bullets = (list) => `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 16px 0;">${list.items.map((it, i) => (
    `<tr><td valign="top" style="width:22px;padding:2px 0;color:${b.accentColor};font-weight:700;">${list.ordered ? `${i + 1}.` : '&#8226;'}</td><td style="padding:2px 0;">${inline(it.text)}${it.details.map(detail).join('')}</td></tr>`
  )).join('')}</table>`;

  const out = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const blk = blocks[i];
    if (blk.type === 'text') {
      out.push(`<p style="margin:0 0 ${blk.endsParagraph ? 16 : 8}px 0;">${blk.lines.map(inline).join('<br>')}</p>`);
    } else if (blk.type === 'heading' || blk.type === 'list') {
      // A heading followed by a list of prices (or a price list on its own) becomes a card.
      const heading = blk.type === 'heading' ? blk : null;
      const list = heading ? (blocks[i + 1]?.type === 'list' ? blocks[i + 1] : null) : blk;
      const priced = list?.items.map((it) => priceItem(it.text));
      if (list && priced.some(Boolean)) {
        const rows = list.items.map((it, j) => (priced[j]
          ? card(it, priced[j], j === 0)
          : `<tr><td style="padding:12px 16px;${j ? `border-top:1px solid ${LINE};` : ''}font-size:14px;">${inline(it.text)}${it.details.map(detail).join('')}</td></tr>`));
        out.push(box(sectionTop(heading) + rows.join('')));
        if (heading) i += 1;
      } else if (heading) {
        out.push(`<div style="font-size:12px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;color:${b.brandColor};margin:6px 0 8px 0;">${inline(heading.title)}${heading.note ? `<span style="font-weight:400;letter-spacing:0;text-transform:none;color:${MUTED};">&nbsp;&middot;&nbsp;${inline(heading.note)}</span>` : ''}</div>`);
      } else {
        out.push(bullets(list));
      }
    }
  }
  return { html: out.join('\n'), hasPrices: blocks.some((blk) => blk.type === 'list' && blk.items.some((it) => priceItem(it.text))) };
}

/** The first real sentence of the reply (not the greeting), shown by mail apps next to the subject. */
function preheaderOf(content) {
  const lines = stripBold(content).split('\n').map((l) => l.trim()).filter(Boolean);
  if (lines.length > 1 && lines[0].length <= 40 && /[,!]$/.test(lines[0])) lines.shift();
  return lines.join(' ').replace(/^[-•*]\s*/gm, '').replace(/\s+/g, ' ').slice(0, 120);
}

/** Settings value, filled in with sensible fallbacks. */
export function brandingWithDefaults(branding = {}, fallbackName = '') {
  const b = typeof branding?.toObject === 'function' ? branding.toObject() : { ...(branding || {}) };
  const brandName = (b.brandName || fallbackName || '').trim();
  return {
    enabled: b.enabled !== false,
    brandName,
    tagline: (b.tagline || '').trim(),
    logoUrl: safeUrl((b.logoUrl || '').trim()),
    brandColor: safeColor(b.brandColor, '#0f766e'),
    accentColor: safeColor(b.accentColor, safeColor(b.brandColor, '#0f766e')),
    signOff: (b.signOff || 'Kind regards,').trim(),
    signatureName: (b.signatureName || (brandName ? `The ${brandName} Team` : '')).trim(),
    phone: (b.phone || '').trim(),
    email: (b.email || '').trim(),
    website: (b.website || '').trim(),
    bookingUrl: safeUrl((b.bookingUrl || '').trim()),
    instagram: (b.instagram || '').trim(),
    address: (b.address || '').trim(),
    footerNote: (b.footerNote || '').trim(),
  };
}

/**
 * Render a reply as a branded email.
 * @returns {{ text: string, html: string | null }} html is null when branding is switched off.
 */
export function renderEmail({ body, branding, language = 'en', fallbackName = '' }) {
  const b = brandingWithDefaults(branding, fallbackName);
  if (!b.enabled) return { text: body, html: null };

  const content = stripSignOff(body);
  const signOff = SIGN_OFFS[language] || b.signOff;
  // "The Surfer Team" -> "Dein The Surfer Team" in German; a name the team chose itself stays as it is.
  const signature = language === 'de' && [`The ${b.brandName} Team`, `${b.brandName} Team`].includes(b.signatureName) ? `Dein ${b.brandName} Team` : b.signatureName;
  const contacts = [
    b.phone && { label: waUrl(b.phone) ? 'WhatsApp' : 'Phone', text: b.phone, href: waUrl(b.phone) || `tel:${b.phone.replace(/[^\d+]/g, '')}` },
    b.email && { label: 'Email', text: b.email, href: `mailto:${b.email}` },
    b.website && { label: 'Web', text: webLabel(webUrl(b.website)), href: webUrl(b.website) },
    b.instagram && { label: 'Instagram', text: b.instagram.startsWith('@') || /^https?:/i.test(b.instagram) ? b.instagram : `@${b.instagram}`, href: instagramUrl(b.instagram) },
  ].filter(Boolean);

  const { html: bodyHtml, hasPrices } = renderBlocks(parseBlocks(content), b);
  // A reply with prices gets a booking button, when a booking page is set.
  const book = hasPrices && b.bookingUrl ? { label: BOOK_LABELS[language] || BOOK_LABELS.en, href: b.bookingUrl } : null;

  // ---- Plain text (for mail apps that do not show HTML) ----
  const text = [
    stripBold(content),
    ...(book ? ['', `${book.label}: ${book.href}`] : []),
    '',
    signOff,
    signature,
    ...(b.brandName && b.brandName !== signature ? [b.brandName] : []),
    ...(b.tagline ? [b.tagline] : []),
    '',
    ...contacts.map((c) => `${c.label}: ${c.text}`),
    ...(b.address ? [b.address] : []),
  ].join('\n').replace(/\n{3,}/g, '\n\n').trim();

  // ---- HTML ----
  const font = "font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;";
  const logo = b.logoUrl
    ? `<td valign="middle" style="padding-right:14px;"><img src="${esc(b.logoUrl)}" height="52" alt="${esc(b.brandName)}" style="display:block;border:0;width:auto;height:52px;max-width:180px;"></td>`
    : '';
  // One contact per line (label | link): stays tidy on phones, where a single long line would wrap.
  const contactHtml = contacts.length ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="${font}font-size:13px;line-height:1.5;">${contacts.map((c) => (
    `<tr><td style="color:#8a8378;padding:2px 14px 2px 0;white-space:nowrap;vertical-align:top;">${esc(c.label)}</td><td style="padding:2px 0;"><a href="${esc(c.href)}" style="color:${b.brandColor};text-decoration:none;">${esc(c.text)}</a></td></tr>`
  )).join('')}</table>` : '';
  const button = book ? `<tr><td class="si-pad" style="padding:0 32px 26px 32px;">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-radius:8px;background:${b.brandColor};">
      <a href="${esc(book.href)}" style="display:inline-block;padding:13px 24px;${font}font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:8px;">${esc(book.label)} &rarr;</a>
    </td></tr></table>
  </td></tr>` : '';
  const preheader = preheaderOf(content);

  const html = `<!DOCTYPE html>
<html lang="${esc(language)}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(b.brandName)}</title>
<style>@media only screen and (max-width:520px){.si-pad{padding-left:18px!important;padding-right:18px!important}.si-outer{padding:10px 6px!important}}</style></head>
<body style="margin:0;padding:0;background:#f4f2ee;">
<div style="display:none;max-height:0;max-width:0;overflow:hidden;opacity:0;mso-hide:all;font-size:1px;line-height:1px;color:#f4f2ee;">${esc(preheader)}${'&nbsp;&zwnj;'.repeat(40)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f4f2ee;">
<tr><td class="si-outer" align="center" style="padding:24px 12px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:10px;overflow:hidden;border:1px solid #e6e1d8;">
  <tr><td style="height:5px;line-height:5px;font-size:0;background:${b.accentColor};">&nbsp;</td></tr>
  <tr><td class="si-pad" style="padding:22px 32px 18px 32px;border-bottom:1px solid #eee9e0;">
    <table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>
      ${logo}
      <td valign="middle" style="${font}">
        <div style="font-size:19px;font-weight:700;letter-spacing:2px;text-transform:uppercase;color:${b.brandColor};">${esc(b.brandName)}</div>
        ${b.tagline ? `<div style="font-size:12px;letter-spacing:0.5px;color:#8a8378;padding-top:3px;">${esc(b.tagline)}</div>` : ''}
      </td>
    </tr></table>
  </td></tr>
  <tr><td class="si-pad" style="padding:28px 32px 8px 32px;${font}font-size:15px;line-height:1.65;color:${INK};">
${bodyHtml}
  </td></tr>
  ${button}
  <tr><td class="si-pad" style="padding:4px 32px 26px 32px;${font}">
    <div style="font-size:15px;color:${INK};">${esc(signOff)}</div>
    <div style="font-size:15px;font-weight:700;color:${INK};padding-top:6px;">${esc(signature)}</div>
    ${b.brandName && b.brandName !== signature ? `<div style="font-size:13px;color:${b.brandColor};font-weight:600;padding-top:2px;">${esc(b.brandName)}</div>` : ''}
    <div style="height:2px;width:56px;background:${b.accentColor};margin:14px 0 12px 0;font-size:0;line-height:0;">&nbsp;</div>
    ${contactHtml}
    ${b.address ? `<div style="font-size:13px;color:#8a8378;padding-top:8px;">${esc(b.address)}</div>` : ''}
  </td></tr>
  ${b.footerNote ? `<tr><td class="si-pad" style="padding:14px 32px;background:#faf8f4;border-top:1px solid #eee9e0;${font}font-size:12px;color:#8a8378;text-align:center;">${esc(b.footerNote)}</td></tr>` : ''}
</table>
</td></tr>
</table>
</body>
</html>`;

  return { text, html };
}
