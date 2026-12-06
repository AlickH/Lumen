import { useLocation } from 'react-router-dom';
import { Activity, Menu } from 'lucide-react';
import { pageMeta } from '../lib/nav';
import { useApp } from '../context/AppContext';
import { initialOf } from '../lib/format';
import { StatusDot } from './ui';
import { useI18n } from '../context/I18nContext';

export function Topbar({ onOpenMobile }: { onOpenMobile: () => void }) {
  const location = useLocation();
  const meta = pageMeta(location.pathname);
  const { t } = useI18n();
  const { status, me, statusError } = useApp();
  const summary = status?.summary;
  const issueCount = summary ? summary.ddnsError + summary.certificatesExpiring : 0;
  const tone = statusError ? 'danger' : issueCount > 0 ? 'warning' : 'success';

  return (
    <header className="flex h-[56px] shrink-0 items-center gap-3 border-b border-line/8 bg-surface px-4 sm:px-5">
      <button
        type="button"
        onClick={onOpenMobile}
        className="-ml-1 flex h-8 w-8 items-center justify-center rounded-md text-muted transition hover:bg-surface2 hover:text-ink lg:hidden"
        aria-label={t('topbar.openMenu')}
      >
        <Menu className="h-4.5 w-4.5" />
      </button>

      <div className="min-w-0">
        <h1 className="truncate text-[17px] font-semibold tracking-tight text-ink">{t(meta.labelKey)}</h1>
        <p className="hidden truncate text-[11px] text-muted sm:block">{t(meta.descriptionKey)}</p>
      </div>

      <div className="ml-auto flex items-center gap-2 sm:gap-3">
        <div className="hidden items-center gap-2 rounded-md border border-line/10 bg-surface2/70 px-2.5 py-1 text-[11px] text-muted md:flex">
          <Activity className="h-3 w-3 text-accent" />
          <span className="tabular text-ink/80">{status?.proxyStats.listeners ?? 0}</span>
          <span className="text-muted/70">{t('overview.listeners')}</span>
        </div>

        <div className="flex items-center gap-1.5 text-[12px] text-muted">
          <StatusDot tone={tone} pulse={!statusError} />
          <span className="hidden sm:inline">
            {statusError ? t('layout.offline') : issueCount > 0 ? t('layout.degraded', { count: issueCount }) : t('core.running')}
          </span>
        </div>

        <div className="flex items-center gap-2 pl-1" title={me?.local ? t('topbar.localMode') : me?.username}>
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-surface3 text-[12px] font-medium text-ink/80">
            {initialOf(me?.username || 'L')}
          </span>
          <span className="hidden max-w-[110px] truncate text-[12px] text-muted sm:block">
            {me?.local ? t('topbar.localMode') : me?.username || 'admin'}
          </span>
        </div>
      </div>
    </header>
  );
}
