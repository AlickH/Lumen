import { useState } from 'react';
import { Download, Monitor, Moon, RefreshCw, Save, Sun, Upload, Zap } from 'lucide-react';
import { useApp, type ThemeMode } from '../context/AppContext';
import { useToast } from '../context/ToastContext';
import { api } from '../lib/api';
import { Button, Card, ConfirmDialog } from '../components/ui';
import { FormSection, SelectInput, TextInput, ToggleRow } from '../components/form';
import { useI18n } from '../context/I18nContext';
import { Segmented } from '../components/ui';
import { LOCALES, type Locale } from '../lib/i18n';
import type { Settings } from '../types';

interface LuckyPlan {
  summary: {
    total: number;
    migrate: number;
    skip: number;
    missingCredentials: number;
    ddns: number;
    certificates: number;
    web: number;
    subrules: number;
    frp: number;
  };
  plan: Record<string, unknown[]>;
}

export function SettingsPage() {
  const { status, refreshStatus, themeMode, setThemeMode } = useApp();
  const { toast } = useToast();
  const { t, mode: localeMode, setMode: setLocaleMode } = useI18n();
  const [draft, setDraft] = useState<Settings | null>(null);
  const [busy, setBusy] = useState('');
  const [detected, setDetected] = useState('');
  const [lucky, setLucky] = useState({ baseUrl: 'http://127.0.0.1:16601', username: '', password: '' });
  const [plan, setPlan] = useState<LuckyPlan | null>(null);
  const [confirmImport, setConfirmImport] = useState(false);
  const [importResult, setImportResult] = useState<string>('');

  const settings = draft ?? status?.settings ?? null;
  const update = (patch: Partial<Settings>) => {
    if (!settings) return;
    setDraft({ ...settings, ...patch });
  };

  const save = async () => {
    if (!settings) return;
    setBusy('save');
    try {
      await api.patch('settings', settings);
      await refreshStatus();
      setDraft(null);
      toast(t('settings.saved'), 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

  const detect = async (family: 4 | 6) => {
    setBusy(`detect${family}`);
    try {
      const result = await api.get<{ ip: string; source: string }>(`ip/detect?family=${family}`, { timeoutMs: 30000 });
      setDetected(t('settings.detected', { family, ip: result.ip, source: result.source }));
      toast(t('settings.detected', { family, ip: result.ip, source: result.source }), 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

  const previewLucky = async () => {
    setBusy('lucky-preview');
    try {
      const result = await api.post<{ summary: LuckyPlan['summary']; plan: LuckyPlan['plan'] }>(
        'import/lucky', { ...lucky, dryRun: true }, { timeoutMs: 120000 },
      );
      setPlan(result as unknown as LuckyPlan);
      setImportResult('');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

  const runImport = async () => {
    setBusy('lucky-import');
    try {
      const result = await api.post<{ applied: Record<string, number>; errors: string[] }>(
        'import/lucky', { ...lucky, dryRun: false }, { timeoutMs: 300000 },
      );
      const parts = Object.entries(result.applied).map(([k, v]) => `${k} ${v}`).join('，');
      setImportResult(`${t('settings.importDone')}：${parts}${result.errors.length ? `；${result.errors.length} 项失败` : ''}`);
      toast(t('settings.importDone'), 'success');
      setConfirmImport(false);
      setPlan(null);
      await refreshStatus();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

  const exportBackup = () => {
    window.open(`${import.meta.env.BASE_URL}api/backup`, '_blank');
  };

  const importBackup = async (file: File) => {
    setBusy('restore');
    try {
      const text = await file.text();
      const payload = JSON.parse(text);
      await api.post('restore', payload, { timeoutMs: 120000 });
      await refreshStatus();
      setDraft(null);
      toast(t('settings.imported'), 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

  if (!settings) return <Card className="text-sm text-muted">{t('common.loading')}</Card>;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" size="sm" icon={<Save className="h-3.5 w-3.5" />} loading={busy === 'save'} disabled={!draft} onClick={() => { void save(); }}>
          {t('common.save')}
        </Button>
        {draft ? (
          <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>{t('common.cancel')}</Button>
        ) : null}
        <Button variant="secondary" size="sm" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => { void refreshStatus(); }}>
          {t('common.refresh')}
        </Button>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-4">
          <FormSection title={t('settings.ipSection')}>
            <div className="space-y-3">
              <TextInput
                label={t('settings.ipSourcesV4')}
                value={settings.ipSourcesV4.join('\n')}
                onChange={(value) => update({ ipSourcesV4: value.split('\n').map((item) => item.trim()).filter(Boolean) })}
                textarea
                rows={4}
                hint={t('settings.ipSourcesHint')}
                mono
              />
              <TextInput
                label={t('settings.ipSourcesV6')}
                value={settings.ipSourcesV6.join('\n')}
                onChange={(value) => update({ ipSourcesV6: value.split('\n').map((item) => item.trim()).filter(Boolean) })}
                textarea
                rows={3}
                hint={t('settings.ipSourcesHint')}
                mono
              />
              <div className="grid gap-3 sm:grid-cols-2">
                <TextInput
                  label={t('settings.ipInterface')}
                  value={settings.ipInterface}
                  onChange={(value) => update({ ipInterface: value })}
                  hint={t('settings.ipInterfaceHint')}
                  placeholder="bond1-ovs"
                  mono
                />
                <TextInput
                  label={t('settings.publicIpOverride')}
                  value={settings.publicIpOverride}
                  onChange={(value) => update({ publicIpOverride: value })}
                  hint={t('settings.publicIpOverrideHint')}
                  mono
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" icon={<Zap className="h-3.5 w-3.5" />} loading={busy === 'detect4'} onClick={() => { void detect(4); }}>
                  {t('settings.detect')} IPv4
                </Button>
                <Button variant="secondary" size="sm" icon={<Zap className="h-3.5 w-3.5" />} loading={busy === 'detect6'} onClick={() => { void detect(6); }}>
                  {t('settings.detect')} IPv6
                </Button>
              </div>
              {detected ? <p className="break-all mono text-[11px] text-accent">{detected}</p> : null}
            </div>
          </FormSection>
        </Card>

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
            <FormSection title={t('settings.ddnsSection')}>
              <div className="space-y-2">
                <ToggleRow label={t('settings.ddnsEnabled')} checked={settings.ddnsEnabled} onChange={(value) => update({ ddnsEnabled: value })} />
                <TextInput
                  label={t('settings.ddnsInterval')}
                  value={String(settings.ddnsIntervalSeconds)}
                  onChange={(value) => update({ ddnsIntervalSeconds: Number(value) || 300 })}
                  type="number"
                />
              </div>
            </FormSection>
            <FormSection title={t('settings.webSection')}>
              <ToggleRow label={t('settings.webEnabled')} checked={settings.webEnabled} onChange={(value) => update({ webEnabled: value })} />
            </FormSection>
            <FormSection title={t('settings.frpSection')}>
              <ToggleRow label={t('settings.frpEnabled')} checked={settings.frpEnabled} onChange={(value) => update({ frpEnabled: value })} />
            </FormSection>
          </Card>

          <Card className="space-y-3">
            <FormSection title={t('settings.certificateSection')}>
              <div className="space-y-2">
                <ToggleRow label={t('settings.sslEnabled')} checked={settings.sslEnabled} onChange={(value) => update({ sslEnabled: value })} />
                <ToggleRow label={t('settings.acmeUseStaging')} checked={settings.acmeUseStaging} onChange={(value) => update({ acmeUseStaging: value })} />
                <div className="grid gap-3 sm:grid-cols-2">
                  <TextInput
                    label={t('settings.sslRenewDays')}
                    value={String(settings.sslRenewDays)}
                    onChange={(value) => update({ sslRenewDays: Number(value) || 30 })}
                    type="number"
                  />
                  <TextInput
                    label={t('settings.sslCheckHours')}
                    value={String(settings.sslCheckHours)}
                    onChange={(value) => update({ sslCheckHours: Number(value) || 6 })}
                    type="number"
                  />
                  <TextInput
                    label={t('settings.acmeEmail')}
                    value={settings.acmeEmail}
                    onChange={(value) => update({ acmeEmail: value })}
                    hint={t('settings.acmeEmailHint')}
                    type="email"
                  />
                  <SelectInput
                    label={t('settings.acmeDirectory')}
                    value={settings.acmeDirectory}
                    options={[
                      { value: 'letsencrypt', label: t('acme.letsencrypt') },
                      { value: 'zerossl', label: t('acme.zerossl') },
                      { value: 'google', label: t('acme.google') },
                      { value: 'buypass', label: t('acme.buypass') },
                    ]}
                    onChange={(value) => update({ acmeDirectory: value })}
                  />
                </div>
              </div>
            </FormSection>
          </Card>

          <Card className="space-y-3">
            <FormSection title={t('settings.importSection')}>
              <div className="space-y-3">
                <p className="text-[11px] leading-relaxed text-muted">{t('settings.importHint')}</p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <TextInput label={t('settings.importBaseUrl')} value={lucky.baseUrl} mono
                    onChange={(value) => setLucky({ ...lucky, baseUrl: value })} placeholder="http://127.0.0.1:16601" />
                  <TextInput label={t('settings.importUser')} value={lucky.username}
                    onChange={(value) => setLucky({ ...lucky, username: value })} />
                  <TextInput label={t('settings.importPassword')} type="password" value={lucky.password}
                    onChange={(value) => setLucky({ ...lucky, password: value })} />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button variant="secondary" size="sm" icon={<Download className="h-3.5 w-3.5" />}
                    loading={busy === 'lucky-preview'} onClick={() => { void previewLucky(); }}>
                    {t('settings.importPreview')}
                  </Button>
                  {plan ? (
                    <Button variant="primary" size="sm" loading={busy === 'lucky-import'}
                      onClick={() => setConfirmImport(true)}>
                      {t('settings.importApply')}
                    </Button>
                  ) : null}
                </div>
                {plan ? (
                  <div className="rounded-lg border border-line/10 bg-surface2/40 p-2.5 text-[11px]">
                    <p className="mb-1.5 font-medium text-ink/85">{t('settings.importPreviewTitle')}</p>
                    <div className="grid grid-cols-2 gap-1 text-muted sm:grid-cols-3">
                      <span>动态域名：{plan.summary.ddns}</span>
                      <span>证书：{plan.summary.certificates}</span>
                      <span>Web 规则：{plan.summary.web}</span>
                      <span>子规则：{plan.summary.subrules}</span>
                      <span>FRP：{plan.summary.frp}</span>
                      <span>缺失凭据：{plan.summary.missingCredentials}</span>
                    </div>
                  </div>
                ) : null}
                {importResult ? <p className="break-all text-[11px] text-success">{importResult}</p> : null}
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
                  <span className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-line/15 px-3 text-xs text-ink transition hover:border-accent/45 hover:text-accent ${busy === 'restore' ? 'opacity-50' : ''}`}>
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
        open={confirmImport}
        title={t('settings.importApply')}
        message={t('settings.importConfirm')}
        confirmText={t('settings.importApply')}
        pending={busy === 'lucky-import'}
        onClose={() => { if (busy !== 'lucky-import') setConfirmImport(false); }}
        onConfirm={() => { void runImport(); }}
      />
    </div>
  );
}
