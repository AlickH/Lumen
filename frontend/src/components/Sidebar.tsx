import { useState } from 'react';
import { NavLink } from 'react-router-dom';
import { Monitor, Moon, Sun, X } from 'lucide-react';
import { NAV_ITEMS } from '../lib/nav';
import { cn } from '../lib/cn';
import { useApp } from '../context/AppContext';
import { StatusDot } from './ui';
import { useI18n } from '../context/I18nContext';

export function Sidebar({ mobileOpen, onCloseMobile }: { mobileOpen: boolean; onCloseMobile: () => void }) {
  const { status, statusError, theme, themeMode, setThemeMode } = useApp();
  const { t } = useI18n();
  const [logoClicks, setLogoClicks] = useState(0);
  const ThemeIcon = themeMode === 'auto' ? Monitor : theme === 'dark' ? Moon : Sun;
  const summary = status?.summary;
  const issueCount = summary ? summary.ddnsError + summary.certificatesExpiring : 0;
  const tone = statusError || (status?.lastErrors?.length ?? 0) > 0 ? 'danger' : issueCount > 0 ? 'warning' : 'success';

  const cycleTheme = () => {
    if (themeMode === 'auto') {
      setThemeMode(theme === 'dark' ? 'light' : 'dark');
    } else if (themeMode === theme) {
      setThemeMode('auto');
    } else {
      setThemeMode(themeMode === 'dark' ? 'light' : 'dark');
    }
  };

  return (
    <>
      {mobileOpen ? (
        <button
          type="button"
          aria-label={t('layout.closeMenu')}
          className="fixed inset-0 z-40 bg-black/45 lg:hidden"
          onClick={onCloseMobile}
        />
      ) : null}
      <aside
        className={cn(
          'fixed inset-y-0 left-0 z-50 flex w-[250px] flex-col bg-bg transition-transform duration-200 ease-out lg:z-30 lg:w-[200px] lg:translate-x-0',
          mobileOpen ? 'translate-x-0' : '-translate-x-full',
        )}
      >
        <div className="flex h-10 shrink-0 items-center justify-end px-2 pt-2 lg:hidden">
          <button
            type="button"
            onClick={onCloseMobile}
            className="rounded p-1.5 text-muted hover:bg-surface2 hover:text-ink"
            aria-label={t('layout.closeMenu')}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <button
          type="button"
          onClick={() => setLogoClicks((value) => value + 1)}
          className="mt-2 flex shrink-0 items-center gap-2.5 px-4 py-2 text-left"
          title={`Lumen${logoClicks > 6 ? ' · ' : ''}`}
        >
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent/15 text-[13px] font-semibold text-accent">L</span>
          <span className="min-w-0">
            <span className="block truncate text-[14px] font-semibold tracking-tight text-ink">Lumen</span>
            <span className="block truncate text-[10px] text-muted">fnOS 域名 & 代理</span>
          </span>
        </button>

        <nav className="mt-1 flex-1 overflow-y-auto px-2 pb-2 no-scrollbar">
          <div className="space-y-0.5">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.path}
                  to={item.path}
                  end={item.path === '/'}
                  onClick={onCloseMobile}
                  className={({ isActive }) => cn('nav-item', isActive && 'nav-item-active')}
                >
                  <Icon className="h-4 w-4 shrink-0" strokeWidth={1.8} />
                  <span className="truncate">{t(item.labelKey)}</span>
                </NavLink>
              );
            })}
          </div>
        </nav>

        <div className="shrink-0 px-2 pb-3 pt-2">
          <div className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-[12px] text-muted">
            <StatusDot tone={tone} pulse={!statusError} />
            <span className="truncate">
              {statusError ? t('layout.offline') : issueCount > 0 ? t('layout.degraded', { count: issueCount }) : t('core.running')}
            </span>
          </div>
          <button
            type="button"
            onClick={cycleTheme}
            className="mt-0.5 flex h-8 w-full items-center gap-2 rounded-lg px-2 text-[12px] text-muted transition hover:bg-surface2 hover:text-ink"
            title={t('topbar.toggleTheme')}
          >
            <ThemeIcon className="h-3.5 w-3.5" />
            <span>{t(`theme.${themeMode}`)}</span>
          </button>
          <div className="px-2 pt-1 text-[10px] text-muted/50">{t('layout.version', { version: status?.app.version ?? '1.0.0' })}</div>
        </div>
      </aside>
    </>
  );
}
