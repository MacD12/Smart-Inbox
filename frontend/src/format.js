// Labels and relative times are translated: see i18n/ (t('category.lead'), timeAgo from useI18n()).

export const contactLabel = (c, unknown = 'Unknown') => c?.name || c?.email || (c?.phone ? `+${c.phone}` : unknown);
