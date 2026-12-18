// Labels and relative times are translated: see i18n/ (t('category.lead'), timeAgo from useI18n()).

export const contactLabel = (c, unknown = 'Unknown') => c?.name || c?.email || (c?.phone ? `+${c.phone}` : unknown);

/** Top of a chart axis: a round, even number, so the middle gridline is a whole number. */
export function niceMax(n) {
  if (n <= 4) return 4;
  const step = 10 ** Math.floor(Math.log10(n));
  return [1, 2, 4, 6, 8, 10].map((m) => m * step).find((v) => v >= n);
}
