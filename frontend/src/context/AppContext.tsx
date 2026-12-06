import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, ApiError } from '../lib/api';
import { usePolling } from '../hooks/usePolling';
import { hostApp } from '../lib/host';
import type { Me, Status } from '../types';

type Theme = 'dark' | 'light';
export type ThemeMode = 'auto' | 'dark' | 'light';

interface AppContextValue {
  me: Me | null;
  status: Status | null;
  statusError: Error | null;
  ready: boolean;
  denied: boolean;
  bootError: Error | null;
  retryBoot: () => Promise<unknown>;
  refreshStatus: () => Promise<Status | null>;
  theme: Theme;
  themeMode: ThemeMode;
  setThemeMode: (mode: ThemeMode) => void;
  toggleTheme: () => void;
}

const AppContext = createContext<AppContextValue | null>(null);

function initialThemeMode(): ThemeMode {
  const stored = localStorage.getItem('lumen-theme-mode');
  if (stored === 'light' || stored === 'dark' || stored === 'auto') return stored;
  return 'auto';
}

function systemTheme(): Theme {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function AppProvider({ children }: { children: ReactNode }) {
  const [themeMode, setThemeMode] = useState<ThemeMode>(initialThemeMode);
  const [hostTheme, setHostTheme] = useState<Theme | null>(null);
  const [systemPreference, setSystemPreference] = useState<Theme>(systemTheme);
  const theme: Theme = themeMode === 'auto' ? (hostTheme ?? systemPreference) : themeMode;

  useEffect(() => {
    const query = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setSystemPreference(query.matches ? 'dark' : 'light');
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    const app = hostApp();
    if (!app) return;
    let active = true;
    try {
      const title = app.setTitle?.('Lumen');
      if (title && typeof title.catch === 'function') title.catch(() => {});
    } catch {
      // Host SDK is optional outside fnOS.
    }
    try {
      const configPromise = app.getPlatformConfig?.();
      if (configPromise && typeof configPromise.then === 'function') {
        configPromise
          .then((config) => {
            if (active && (config.theme === 'dark' || config.theme === 'light')) setHostTheme(config.theme);
          })
          .catch(() => {});
      }
    } catch {
      // Host SDK is optional outside fnOS.
    }
    const onHostTheme = (value: unknown) => {
      if (value === 'dark' || value === 'light') setHostTheme(value);
    };
    try {
      void app.$on?.('os/theme', onHostTheme);
    } catch {
      // Event subscription is best effort.
    }
    return () => {
      active = false;
      try {
        void app.$off?.('os/theme', onHostTheme);
      } catch {
        // Event unsubscribe is best effort.
      }
    };
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
    localStorage.setItem('lumen-theme-mode', themeMode);
    localStorage.setItem('lumen-theme-resolved', theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'dark' ? '#0b0b0b' : '#f2f2f2');
  }, [theme, themeMode]);

  const mePoll = usePolling<{ user: Me }>(() => api.get('me'), 0);
  const me = mePoll.data?.user ?? null;
  const denied = mePoll.error instanceof ApiError && mePoll.error.status === 403;
  const meReady = Boolean(me) || denied;

  const statusPoll = usePolling<Status>(() => api.get('status'), 5000, { enabled: meReady });

  const refreshStatus = useCallback(async () => statusPoll.refresh(), [statusPoll]);

  const toggleTheme = useCallback(() => {
    setThemeMode(theme === 'dark' ? 'light' : 'dark');
  }, [theme]);

  const bootError = mePoll.error && !denied ? mePoll.error : null;
  const retryBoot = useCallback(async () => {
    const user = await mePoll.refresh();
    if (user) await statusPoll.refresh();
  }, [mePoll, statusPoll]);

  const value = useMemo<AppContextValue>(
    () => ({
      me,
      status: statusPoll.data,
      statusError: statusPoll.error,
      ready: meReady && Boolean(statusPoll.data),
      denied,
      bootError,
      retryBoot,
      refreshStatus,
      theme,
      themeMode,
      setThemeMode,
      toggleTheme,
    }),
    [me, statusPoll.data, statusPoll.error, meReady, denied, bootError, retryBoot, refreshStatus, theme, themeMode, toggleTheme],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const context = useContext(AppContext);
  if (!context) throw new Error('useApp must be used within AppProvider');
  return context;
}
