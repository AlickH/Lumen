import zh, { type Dict } from './locales/zh';
import en from './locales/en';

export type Locale = 'zh' | 'en' | 'auto';

export const LOCALES: Array<{ value: Locale; labelKey: string }> = [
  { value: 'auto', labelKey: 'locale.auto' },
  { value: 'zh', labelKey: 'locale.zh' },
  { value: 'en', labelKey: 'locale.en' },
];

const DICTS: Record<'zh' | 'en', unknown> = { zh, en };

const STORAGE_KEY = 'lumen-locale';

export function detectLocale(): 'zh' | 'en' {
  const languages = typeof navigator === 'undefined' ? [] : [navigator.language, ...(navigator.languages ?? [])];
  return languages.some((item) => String(item).toLowerCase().startsWith('zh')) ? 'zh' : 'en';
}

export function readLocaleMode(): Locale {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored === 'zh' || stored === 'en' || stored === 'auto') return stored;
  return 'auto';
}

export function writeLocaleMode(mode: Locale): void {
  localStorage.setItem(STORAGE_KEY, mode);
}

export function resolveLocale(mode: Locale): 'zh' | 'en' {
  return mode === 'auto' ? detectLocale() : mode;
}

let activeLocale: 'zh' | 'en' = 'zh';

export function setActiveLocale(locale: 'zh' | 'en'): void {
  activeLocale = locale;
}

function lookup(dict: unknown, key: string): string | undefined {
  const value = key
    .split('.')
    .reduce<unknown>((acc, part) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[part] : undefined), dict);
  return typeof value === 'string' ? value : undefined;
}

export function tGlobal(key: string, vars?: Record<string, string | number>): string {
  return translate(activeLocale, key, vars);
}

export function translate(locale: 'zh' | 'en', key: string, vars?: Record<string, string | number>): string {
  const text = lookup(DICTS[locale], key) ?? lookup(DICTS.zh, key) ?? key;
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match));
}

export type { Dict };
