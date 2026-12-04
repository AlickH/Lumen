import { AlertTriangle, Loader2, ShieldAlert } from 'lucide-react';
import { Button } from '../components/ui';
import { Logo } from '../components/Logo';
import { useI18n } from '../context/I18nContext';

export function BootSplash() {
  const { t } = useI18n();
  return (
    <div className="flex h-screen flex-col items-center justify-center gap-4 bg-bg">
      <Logo size={54} className="animate-pulse-soft" />
      <div className="text-center">
        <p className="text-sm font-medium text-ink">{t('boot.title')}</p>
        <p className="mt-1 text-xs text-muted">{t('boot.subtitle')}</p>
      </div>
      <Loader2 className="h-4 w-4 animate-spin text-muted" />
    </div>
  );
}

export function BootError({ message, onRetry, pending }: { message: string; onRetry: () => void; pending: boolean }) {
  const { t } = useI18n();
  return (
    <div className="flex h-screen flex-col items-center justify-center gap-4 bg-bg px-6">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-danger/20 bg-danger/10 text-danger">
        <AlertTriangle className="h-5 w-5" />
      </div>
      <div className="max-w-md text-center">
        <p className="text-sm font-medium text-ink">{t('boot.error')}</p>
        <p className="mt-1.5 break-words text-xs leading-relaxed text-muted">{message}</p>
      </div>
      <Button variant="secondary" size="sm" loading={pending} onClick={onRetry}>{t('boot.retry')}</Button>
    </div>
  );
}

export function DeniedPage() {
  const { t } = useI18n();
  return (
    <div className="flex h-screen flex-col items-center justify-center gap-4 bg-bg px-6">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-warning/20 bg-warning/10 text-warning">
        <ShieldAlert className="h-5 w-5" />
      </div>
      <div className="max-w-md text-center">
        <p className="text-sm font-medium text-ink">{t('boot.denied')}</p>
        <p className="mt-1.5 text-xs leading-relaxed text-muted">{t('boot.deniedHint')}</p>
      </div>
    </div>
  );
}
