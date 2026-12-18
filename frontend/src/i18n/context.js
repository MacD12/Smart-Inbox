import { createContext, useContext } from 'react';

/**
 * The dashboard language. Kept apart from index.jsx (which exports only components),
 * so React Fast Refresh can update the page in place when a translation changes.
 * Use it in a component: const { t, timeAgo, locale } = useI18n();
 */
export const I18nContext = createContext(null);
export const useI18n = () => useContext(I18nContext);
