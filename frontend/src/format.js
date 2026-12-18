// Labels and relative times are translated: see i18n/ (t('category.lead'), timeAgo from useI18n()).

export const contactLabel = (c, unknown = 'Unknown') => c?.name || c?.email || (c?.phone ? `+${c.phone}` : unknown);

/** Top of a chart axis: a round, even number, so the middle gridline is a whole number. */
export function niceMax(n) {
  if (n <= 4) return 4;
  const step = 10 ** Math.floor(Math.log10(n));
  return [1, 2, 4, 6, 8, 10].map((m) => m * step).find((v) => v >= n);
}

/** Put the tooltip beside the hovered column, on the side with more room, so it never leaves the chart. */
export function tipPosition(i, n) {
  return (i + 0.5) / n > 0.5
    ? { right: `calc(${(1 - i / n) * 100}% + 6px)` }
    : { left: `calc(${((i + 1) / n) * 100}% + 6px)` };
}

/** Small AI costs need more digits: $0.0042, but $12.30. */
export const usd = (n, locale) => new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: Math.abs(n) < 1 ? 4 : 2 }).format(n);
