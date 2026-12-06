import { useState } from 'react';
import { Download, Monitor, Moon, RefreshCw, Sun, Upload } from 'lucide-react';
import { useApp, type ThemeMode } from '../context/AppContext';
import { useToast } from '../context/ToastContext';
import { api } from '../lib/api';
import { Button, Card, ConfirmDialog, Segmented } from '../components/ui';
import { FormSection } from '../components/form';
import { useI18n } from '../context/I18nContext';
import { LOCALES, type Locale } from '../lib/i18n';

export function SettingsPage() {
  const { status, refreshStatus, themeMode, setThemeMode } = useApp();
  const { toast } = useToast();
  const { t, mode: localeMode, setMode: setLocaleMode } = useI18n();
  const [restoring, setRestoring] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<unknown>(null);
  const settings = status?.settings ?? null;

  const exportBackup = () => {
    window.open(`${import.meta.env.BASE_URL}api/backup`, '_blank');
  };

  const importBackup = async (file: File) => {
    try {
      setPendingRestore(JSON.parse(await file.text()));
    } catch {
      toast(t('settings.importInvalid'), 'error');
    }
  };

  const confirmRestore = async () => {
    if (!pendingRestore) return;
    setRestoring(true);
    try {
      await api.post('restore', pendingRestore, { timeoutMs: 120000 });
      await refreshStatus();
      toast(t('settings.imported'), 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setRestoring(false);
      setPendingRestore(null);
    }
  };

  if (!settings) return <Card className="text-sm text-muted">{t('common.loading')}</Card>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => { void refreshStatus(); }}>
          {t('common.refresh')}
        </Button>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="space-y-4">
          <Card className="space-y-3">
            <FormSection title={t('settings.appearanceSection')}>
              <div className="space-y-3">
                <div>
                  <p className="mb-1.5 text-[11px] text-muted">{t('settings.themeMode')}</p>
                  <Segmented<ThemeMode>
                    value={themeMode}
                    onChange={setThemeMode}
                    options={[
                      { value: 'auto', label: t('theme.auto'), icon: <Monitor className="h-3 w-3" /> },
                      { value: 'light', label: t('theme.light'), icon: <Sun className="h-3 w-3" /> },
                      { value: 'dark', label: t('theme.dark'), icon: <Moon className="h-3 w-3" /> },
                    ]}
                  />
                </div>
                <div>
                  <p className="mb-1.5 text-[11px] text-muted">{t('settings.language')}</p>
                  <Segmented<Locale>
                    value={localeMode}
                    onChange={setLocaleMode}
                    options={LOCALES.map((item) => ({ value: item.value, label: t(item.labelKey) }))}
                  />
                  <p className="mt-1 text-[10px] text-muted/70">{t('settings.localeAutoHint')}</p>
                </div>
              </div>
            </FormSection>
          </Card>

          <Card className="space-y-3">
            <FormSection title={t('settings.backupSection')}>
              <p className="text-[11px] leading-relaxed text-muted">{t('settings.backupHint')}</p>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" icon={<Download className="h-3.5 w-3.5" />} onClick={exportBackup}>{t('settings.exportBackup')}</Button>
                <label className="inline-flex">
                  <input
                    type="file"
                    accept="application/json"
                    className="hidden"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      if (file) void importBackup(file);
                      event.target.value = '';
                    }}
                  />
                  <span className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-line/15 px-3 text-xs text-ink transition hover:border-accent/45 hover:text-accent ${restoring ? 'opacity-50' : ''}`}>
                    <Upload className="h-3.5 w-3.5" />
                    {t('settings.importBackup')}
                  </span>
                </label>
              </div>
            </FormSection>
          </Card>
        </div>
      </div>

      <ConfirmDialog
        open={pendingRestore !== null}
        title={t('settings.importBackup')}
        message={t('settings.importConfirm')}
        danger
        pending={restoring}
        onClose={() => { if (!restoring) setPendingRestore(null); }}
        onConfirm={() => { void confirmRestore(); }}
      />
    </div>
  );
}