import fr from '../locales/fr.json';
import pt from '../locales/pt.json';

/**
 * The English text is the key, so a missing translation shows good English instead of a code. To add a language, copy
 * a file in src/locales, translate its values and list it here. A test checks that no text is missing.
 */
const dictionaries: Record<string, Record<string, string>> = { en: {}, fr, pt };
export const LOCALES = [{ id: 'en', name: 'English' }, { id: 'fr', name: 'Français' }, { id: 'pt', name: 'Português' }];

const wanted = localStorage.getItem('baobab-locale') ?? navigator.languages.map((l) => l.slice(0, 2)).find((l) => l in dictionaries) ?? 'en';
export const locale = wanted in dictionaries ? wanted : 'en';
document.documentElement.lang = locale;

export function t(text: string, values: Record<string, string | number> = {}): string {
  return (dictionaries[locale]![text] ?? text).replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
}
export function setLocale(id: string) { localStorage.setItem('baobab-locale', id); location.reload(); }
export const number = (n: number) => n.toLocaleString(locale);
export const dateTime = (ms: number) => new Date(ms).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
