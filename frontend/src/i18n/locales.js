import en from './en.js';
import si from './si.js';
import ta from './ta.js';

/**
 * Dashboard translations. To add a language:
 *   1. copy en.js to <code>.js (e.g. de.js) and translate the values (keep the {placeholders})
 *   2. import it here and add it to LOCALES
 * Missing keys fall back to English, so a partial translation still works.
 * (Kept apart from index.jsx so editing translations hot-reloads instead of reloading the page.)
 */
export const LOCALES = [
  { code: 'en', name: 'English', dict: en },
  { code: 'si', name: 'සිංහල', dict: si },
  { code: 'ta', name: 'தமிழ்', dict: ta },
];

export { en };
