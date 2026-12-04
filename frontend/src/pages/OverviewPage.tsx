import { useEffect, useMemo, useState } from 'react';
import { Activity, ArrowUpRight, FileKey2, Globe2, Network, RefreshCw, RotateCw, ShieldCheck } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useApp } from '../context/AppContext';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { Button, Card, StatusDot } from '../components/ui';
import { formatDateTime, formatDuration, formatNumber } from '../lib/format';
import { useI18n } from '../context/I18nContext';

interface StatCardProps {
  to: string;
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  value: string;
  hint: string;
  tone: 'accent' | 'success' | 'warning' | 'danger';
}

function StatCard({ to, icon: Icon, title, value, hint, tone }: StatCardProps) {
  const tones = {
    accent: 'text-accent bg-accent/10 border-accent/20',
    success: 'text-success bg-success/10 border-success/20',
    warning: 'text-warning bg-warning/10 border-warning/20',
    danger: 'text-danger bg-danger/10 border-danger/20',
  };
  return (
    <Link to={to} className="group block">
      <Card className="h-full transition hover:border-accent/30">
        <div className="flex items-start justify-between gap-3">
          <div className={`flex h-9 w-9 items-center justify-center rounded-lg border ${tones[tone]}`}>
            <Icon className="h-4 w-4" />
          </div>
          <ArrowUpRight className="h-3.5 w-3.5 text-muted/40 transition group-hover:text-accent" />
        </div>
        <p className="mt-3 text-[11px] uppercase tracking-wide text-muted">{title}</p>
        <p className="mt-0.5 text-2xl font-semibold tabular text-ink">{value}</p>
        <p className="mt-1 text-[11px] leading-relaxed text-muted">{hint}</p>
      </Card>
    </Link>
  );
}

export function OverviewPage() {
  const { status, statusError, refreshStatus } = useApp();
  const { toast } = useToast();
  const { t, locale } = useI18n();
  const [busy, setBusy] = useState<string>('');
  const [now, setNow] = useState(Date.now());
  const fetchedAt = useMemo(() => Date.now() - (status?.runtime.uptimeSec ?? 0) * 1000, [status?.runtime.uptimeSec]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const summary = status?.summary;
  const runtime = status?.runtime;
  const uptimeSeconds = runtime ? runtime.uptimeSec : 0;

  const run = async (key: string, action: () => Promise<unknown>, message: string) => {
    setBusy(key);
    try {
      await action();
      await refreshStatus();
      toast(message, 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <StatCard
          to="/ddns"
          icon={Globe2}
          title={t('overview.ddnsCard')}
          value={String(summary?.ddnsTotal ?? 0)}
          hint={t('overview.ddnsHint', { total: summary?.ddnsTotal ?? 0, errors: summary?.ddnsError ?? 0 })}
          tone={summary?.ddnsError ? 'warning' : 'accent'}
        />
        <StatCard
          to="/web"
          icon={Network}
          title={t('overview.webCard')}
          value={`${summary?.webActive ?? 0}/${summary?.webRules ?? 0}`}
          hint={t('overview.webHint', { active: summary?.webActive ?? 0, total: summary?.webRules ?? 0 })}
          tone="success"
        />
        <StatCard
          to="/certificates"
          icon={FileKey2}
          title={t('overview.certCard')}
          value={String(summary?.certificates ?? 0)}
          hint={t('overview.certHint', {
            total: summary?.certificates ?? 0,
            attention: summary?.certificatesExpiring ?? 0,
          })}
          tone={summary?.certificatesExpiring ? 'warning' : 'accent'}
        />
        <StatCard
          to="/frp"
          icon={Activity}
          title={t('overview.frpCard')}
          value={`${summary?.frpRunning ?? 0}/${summary?.frpInstances ?? 0}`}
          hint={t('overview.frpHint', { running: summary?.frpRunning ?? 0, total: summary?.frpInstances ?? 0 })}
          tone={summary?.frpRunning ? 'success' : 'accent'}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-[1.15fr_0.85fr]">
        <Card className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium text-ink">{t('overview.quickStart')}</h2>
            <Button
              variant="ghost"
              size="sm"
              icon={<RefreshCw className="h-3.5 w-3.5" />}
              onClick={() => { void refreshStatus(); }}
            >
              {t('common.refresh')}
            </Button>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            <Button
              variant="secondary"
              size="sm"
              className="justify-start"
              loading={busy === 'ddns'}
              icon={<Globe2 className="h-3.5 w-3.5" />}
              onClick={() => { void run('ddns', () => api.post('ddns/run'), t('ddns.runAllDone')); }}
            >
              {t('overview.quickDdns')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              className="justify-start"
              loading={busy === 'web'}
              icon={<Network className="h-3.5 w-3.5" />}
              onClick={() => { void run('web', () => api.patch('settings', { webEnabled: status?.settings.webEnabled ?? true }), t('web.reloaded')); }}
            >
              {t('overview.quickWeb')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              className="justify-start"
              loading={busy === 'cert'}
              icon={<ShieldCheck className="h-3.5 w-3.5" />}
              onClick={() => { void run('cert', () => api.post('certificates/check', {}, { timeoutMs: 300000 }), t('certificates.checked')); }}
            >
              {t('overview.quickCert')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              className="justify-start"
              loading={busy === 'frp'}
              icon={<RotateCw className="h-3.5 w-3.5" />}
              onClick={() => {
                void run(
                  'frp',
                  async () => {
                    const list = await api.get<{ instances: Array<{ id: string; running: boolean }> }>('frp');
                    for (const instance of list.instances) {
                      if (instance.running) await api.post(`frp/${instance.id}/restart`, {});
                    }
                  },
                  t('frp.restarted'),
                );
              }}
            >
              {t('overview.quickFrp')}
            </Button>
          </div>
        </Card>

        <Card className="space-y-2.5">
          <h2 className="text-sm font-medium text-ink">{t('overview.title')}</h2>
          <div className="space-y-1.5 text-[12px]">
            <Row label={t('overview.hostname')} value={runtime?.hostname || '—'} mono />
            <Row label={t('overview.platform')} value={runtime?.platform || '—'} mono />
            <Row label={t('overview.node')} value={runtime?.node || '—'} mono />
            <Row
              label={t('overview.uptime')}
              value={runtime ? formatDuration(uptimeSeconds + Math.max(0, Math.round((now - fetchedAt) / 1000)), t) : '—'}
            />
            <Row label={t('overview.requests')} value={formatNumber(status?.proxyStats.requests ?? 0, locale)} />
            <Row label={t('overview.connections')} value={formatNumber(status?.proxyStats.activeConnections ?? 0, locale)} />
            <Row label={t('overview.listeners')} value={formatNumber(status?.proxyStats.listeners ?? 0, locale)} />
          </div>
        </Card>
      </div>

      <Card className="space-y-3">
        <div className="flex items-center gap-2">
          <h2 className="text-sm font-medium text-ink">{t('overview.recentErrors')}</h2>
          <StatusDot tone={status?.lastErrors?.length ? 'danger' : 'success'} />
        </div>
        {status?.lastErrors?.length ? (
          <div className="space-y-1.5">
            {status.lastErrors.map((entry) => (
              <div key={entry.id} className="flex items-start gap-2 rounded-lg border border-danger/10 bg-danger/5 px-2.5 py-1.5 text-[12px]">
                <span className="mt-0.5 shrink-0 mono text-[10px] text-muted">{formatDateTime(entry.time, locale)}</span>
                <span className="shrink-0 rounded bg-danger/12 px-1 text-[10px] text-danger">{entry.source}</span>
                <span className="min-w-0 flex-1 break-all text-ink/85">{entry.message}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[12px] text-muted">{statusError ? statusError.message : t('overview.noErrors')}</p>
        )}
      </Card>
    </div>
  );
}

function Row({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-line/6 pb-1.5 last:border-0 last:pb-0">
      <span className="shrink-0 text-muted">{label}</span>
      <span className={`min-w-0 truncate text-right text-ink/85 ${mono ? 'mono text-[11px]' : 'tabular'}`}>{value}</span>
    </div>
  );
}
