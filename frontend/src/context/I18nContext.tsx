import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { readLocaleMode, resolveLocale, setActiveLocale, translate, writeLocaleMode, type Locale } from '../lib/i18n';

interface I18nValue {
  mode: Locale;
  locale: 'zh' | 'en';
  setMode: (mode: Locale) => void;
  t: (key: string, vars?: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<Locale>(() => readLocaleMode());
  const [locale, setLocale] = useState<'zh' | 'en'>(() => resolveLocale(mode));

  useEffect(() => {
    setLocale(resolveLocale(mode));
    if (mode !== 'auto') return undefined;
    const onChange = () => setLocale(resolveLocale('auto'));
    window.addEventListener('languagechange', onChange);
    return () => window.removeEventListener('languagechange', onChange);
  }, [mode]);

  useEffect(() => {
    setActiveLocale(locale);
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
  }, [locale]);

  const setMode = useCallback((next: Locale) => {
    writeLocaleMode(next);
    setModeState(next);
  }, []);

  const t = useCallback(
    (key: string, vars?: Record<string, string | number>) => translate(locale, key, vars),
    [locale],
  );

  const value = useMemo<I18nValue>(() => ({ mode, locale, setMode, t }), [mode, locale, setMode, t]);

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const value = useContext(I18nContext);
  if (!value) throw new Error('useI18n must be used inside I18nProvider');
  return value;
}
