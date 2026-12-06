import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Download, FileKey2, Plus, RefreshCw, Settings2, Sparkles, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { Badge, Button, Card, ConfirmDialog, EmptyState, Modal, Segmented, Switch } from '../components/ui';
import { FormSection, NumberInput, SelectInput, TextInput } from '../components/form';
import { CredentialPicker } from '../components/CredentialPicker';
import { formatDate, formatDateTime } from '../lib/format';
import { useI18n } from '../context/I18nContext';
import { useSettingsEditor } from '../hooks/useSettingsEditor';
import type { Certificate, DdnsProvider, Settings } from '../types';

interface FormState {
  id: string;
  name: string;
  domains: string;
  challenge: 'dns-01' | 'http-01';
  provider: string;
  zone: string;
  credentialId: string;
  keyType: 'ec-256' | 'rsa-2048';
  enabled: boolean;
}

const EMPTY_FORM: FormState = {
  id: '',
  name: '',
  domains: '',
  challenge: 'dns-01',
  provider: 'cloudflare',
  zone: '',
  credentialId: '',
  keyType: 'ec-256',
  enabled: true,
};

const STATUS_TONE: Record<string, 'success' | 'warning' | 'danger' | 'neutral' | 'accent'> = {
  valid: 'success',
  expiring: 'warning',
  expired: 'danger',
  error: 'danger',
  pending: 'accent',
  missing: 'neutral',
};

export function CertificatesPage() {
  const { toast } = useToast();
  const { t, locale } = useI18n();
  const [certificates, setCertificates] = useState<Certificate[]>([]);
  const [providers, setProviders] = useState<DdnsProvider[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [form, setForm] = useState<FormState | null>(null);
  const [removing, setRemoving] = useState<Certificate | null>(null);
  const [issuing, setIssuing] = useState<Certificate | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsEditor = useSettingsEditor({
    onError: (message) => toast(message, 'error'),
  });

  const load = useCallback(async () => {
    try {
      const [list, providerList] = await Promise.all([
        api.get<{ certificates: Certificate[] }>('certificates'),
        api.get<{ providers: DdnsProvider[] }>('ddns/providers'),
      ]);
      setCertificates(list.certificates);
      setProviders(providerList.providers);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const dnsProviders = useMemo(() => providers.filter((item) => item.id !== 'callback'), [providers]);


  const openForm = (certificate?: Certificate) => {
    if (certificate) {
      setForm({
        id: certificate.id,
        name: certificate.name,
        domains: certificate.domains.join('\n'),
        challenge: certificate.challenge,
        provider: certificate.provider || 'cloudflare',
        zone: certificate.zone,
        credentialId: certificate.credentialId || '',
        keyType: certificate.keyType,
        enabled: certificate.enabled,
      });
      return;
    }
    setForm({ ...EMPTY_FORM });
  };

  const payloadFromForm = (state: FormState) => ({
    name: state.name,
    domains: state.domains.split('\n').map((item) => item.trim()).filter(Boolean),
    source: 'acme',
    challenge: state.challenge,
    provider: state.challenge === 'dns-01' ? state.provider : '',
    zone: state.zone,
    credentialId: state.credentialId,
    keyType: state.keyType,
    autoRenew: true,
    enabled: state.enabled,
  });

  const save = async () => {
    if (!form) return;
    setBusy('save');
    try {
      const payload = payloadFromForm(form);
      if (form.id) await api.patch(`certificates/${form.id}`, payload);
      else await api.post('certificates', payload);
      toast(t('certificates.saved'), 'success');
      setForm(null);
      await load();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

  const issue = async () => {
    if (!issuing) return;
    setBusy('issue');
    try {
      await api.post(`certificates/${issuing.id}/issue`);
      toast(t('certificates.issueStarted'), 'info');
      setIssuing(null);
      await load();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
      setIssuing(null);
      await load();
    } finally {
      setBusy('');
    }
  };

  const openSettings = async () => {
    try {
      const result = await api.get<{ settings: Settings }>('settings');
      settingsEditor.open(result.settings);
      setSettingsOpen(true);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  };

  const closeSettings = () => {
    void settingsEditor.close();
    setSettingsOpen(false);
  };

  // 签发在后台进行：有 pending 证书时轮询列表，状态落定后给出结果提示。
  const pendingCount = certificates.filter((item) => item.status === 'pending').length;
  const previousStatus = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    if (!pendingCount) return;
    const timer = setInterval(() => { void load(); }, 3000);
    return () => clearInterval(timer);
  }, [pendingCount, load]);

  useEffect(() => {
    const previous = previousStatus.current;
    for (const certificate of certificates) {
      if (previous.get(certificate.id) !== 'pending' || certificate.status === 'pending') continue;
      if (certificate.status === 'error') {
        toast(certificate.lastError || t('certificates.issueFailed'), 'error');
      } else {
        toast(t('certificates.issued'), 'success');
      }
    }
    previousStatus.current = new Map(certificates.map((item) => [item.id, item.status]));
  }, [certificates, t, toast]);

  const remove = async () => {
    if (!removing) return;
    setBusy('remove');
    try {
      await api.delete(`certificates/${removing.id}`);
      toast(t('certificates.deleted'), 'success');
      setRemoving(null);
      await load();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

  const statusLabel = (status: string) => {
    const map: Record<string, string> = {
      valid: t('certificates.statusValid'),
      expiring: t('certificates.statusExpiring'),
      expired: t('certificates.statusExpired'),
      error: t('certificates.statusError'),
      pending: t('certificates.statusPending'),
      missing: t('certificates.statusMissing'),
    };
    return map[status] || status;
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => openForm()}>
          {t('certificates.add')}
        </Button>
        <Button variant="secondary" size="sm" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => { void load(); }}>
          {t('common.refresh')}
        </Button>
        <Button variant="ghost" size="sm" className="ml-auto" icon={<Settings2 className="h-3.5 w-3.5" />} onClick={() => { void openSettings(); }}>
          {t('common.pageSettings')}
        </Button>
      </div>

      {loading ? (
        <Card className="text-sm text-muted">{t('common.loading')}</Card>
      ) : certificates.length === 0 ? (
        <Card padded={false}>
          <EmptyState
            icon={<FileKey2 className="h-5 w-5" />}
            title={t('certificates.empty')}
            description={t('certificates.emptyHint')}
            action={<Button variant="primary" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => openForm()}>{t('certificates.add')}</Button>}
          />
        </Card>
      ) : (
        <div className="space-y-2.5">
          {certificates.map((certificate) => (
            <Card key={certificate.id} className="space-y-2.5">
              <div className="flex flex-wrap items-start gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-ink">{certificate.name}</span>
                    <Badge tone={STATUS_TONE[certificate.effectiveStatus] || 'neutral'}>{statusLabel(certificate.effectiveStatus)}</Badge>
                    <Badge tone="accent">{t('certificates.autoRenewBadge')}</Badge>
                    {certificate.effectiveStatus !== 'pending' && certificate.daysLeft !== null ? (
                      <span className={`text-[11px] ${certificate.daysLeft <= 14 ? 'text-warning' : 'text-muted'}`}>
                        {certificate.effectiveStatus === 'expired'
                          ? t('certificates.expired')
                          : t('certificates.daysLeft', { days: certificate.daysLeft })}
                      </span>
                    ) : null}
                  </div>
                  <p className="mt-1 break-all mono text-[11px] text-muted">{certificate.domains.join(', ') || '—'}</p>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Sparkles className="h-3.5 w-3.5" />}
                    loading={busy === 'issue' || certificate.effectiveStatus === 'pending'}
                    onClick={() => setIssuing(certificate)}
                  >
                    {t('certificates.issue')}
                  </Button>
                  {certificate.hasCertificate ? (
                    <>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon={<Download className="h-3.5 w-3.5" />}
                        onClick={() => { window.open(`${import.meta.env.BASE_URL}api/certificates/${certificate.id}/download?type=crt`, '_blank'); }}
                      >
                        {t('certificates.downloadCert')}
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => { window.open(`${import.meta.env.BASE_URL}api/certificates/${certificate.id}/download?type=key`, '_blank'); }}
                      >
                        {t('certificates.downloadKey')}
                      </Button>
                    </>
                  ) : null}
                  <Button variant="ghost" size="sm" onClick={() => openForm(certificate)}>{t('common.edit')}</Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-danger/80 hover:text-danger"
                    icon={<Trash2 className="h-3.5 w-3.5" />}
                    onClick={() => setRemoving(certificate)}
                  />
                </div>
              </div>

              <div className="grid gap-x-4 gap-y-1.5 text-[11px] sm:grid-cols-2 lg:grid-cols-4">
                <Meta label={t('certificates.validFrom')} value={formatDate(certificate.notBefore, locale)} />
                <Meta label={t('certificates.validTo')} value={formatDate(certificate.notAfter, locale)} />
                <Meta label={t('certificates.issuer')} value={certificate.issuer || '—'} />
                <Meta label={t('certificates.keyType')} value={certificate.keyType} mono />
              </div>

              {certificate.lastIssuedAt ? (
                <p className="text-[10px] text-muted/70">
                  {t('certificates.issued')}：{formatDateTime(certificate.lastIssuedAt, locale)}
                </p>
              ) : null}

              {certificate.lastError ? (
                <div className="flex items-start gap-1.5 rounded-lg border border-danger/12 bg-danger/5 px-2.5 py-1.5 text-[11px] text-danger/90">
                  <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                  <span className="min-w-0 flex-1 break-all">{certificate.lastError}</span>
                </div>
              ) : null}
            </Card>
          ))}
        </div>
      )}

      <Modal
        open={form !== null}
        onClose={() => setForm(null)}
        title={form?.id ? t('certificates.edit') : t('certificates.add')}
        size="lg"
        footer={(
          <>
            <Button variant="ghost" size="sm" onClick={() => setForm(null)}>{t('common.cancel')}</Button>
            <Button variant="primary" size="sm" loading={busy === 'save'} onClick={() => { void save(); }}>{t('common.save')}</Button>
          </>
        )}
      >
        {form ? (
          <div className="space-y-4">
            <FormSection title={t('certificates.acmeSection')}>
              <div className="space-y-3">
                <div className="grid gap-3 sm:grid-cols-2">
                  <TextInput label={t('certificates.name')} value={form.name} onChange={(value) => setForm({ ...form, name: value })} placeholder="example.com" />
                  <SelectInput
                    label={t('certificates.keyType')}
                    value={form.keyType}
                    options={[
                      { value: 'ec-256', label: 'ECDSA P-256' },
                      { value: 'rsa-2048', label: 'RSA 2048' },
                    ]}
                    onChange={(value) => setForm({ ...form, keyType: value as 'ec-256' | 'rsa-2048' })}
                  />
                </div>
                <TextInput
                  label={t('certificates.domains')}
                  value={form.domains}
                  onChange={(value) => setForm({ ...form, domains: value })}
                  placeholder={'example.com\n*.example.com'}
                  hint={t('certificates.domainsHint')}
                  textarea
                  rows={3}
                  mono
                />
              </div>
            </FormSection>

            <FormSection title={t('certificates.challenge')}>
                <div className="space-y-3">
                  <Segmented<'dns-01' | 'http-01'>
                    value={form.challenge}
                    onChange={(value) => setForm({ ...form, challenge: value })}
                    options={[
                      { value: 'dns-01', label: t('certificates.challengeDns') },
                      { value: 'http-01', label: t('certificates.challengeHttp') },
                    ]}
                  />
                  {form.challenge === 'dns-01' ? (
                    <>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <SelectInput
                          label={t('certificates.provider')}
                          value={form.provider}
                          options={dnsProviders.map((item) => ({ value: item.id, label: item.label }))}
                          onChange={(value) => setForm({ ...form, provider: value, credentialId: '' })}
                        />
                        <TextInput
                          label={t('certificates.zone')}
                          value={form.zone}
                          onChange={(value) => setForm({ ...form, zone: value })}
                          placeholder="example.com"
                          hint={t('ddns.zoneHint')}
                          mono
                        />
                      </div>
                      <CredentialPicker
                        providers={dnsProviders}
                        provider={form.provider}
                        value={form.credentialId}
                        onChange={(credentialId) => setForm({ ...form, credentialId })}
                      />
                    </>
                  ) : (
                    <p className="rounded-lg border border-line/8 bg-surface2/40 px-3 py-2 text-[11px] leading-relaxed text-muted">
                      使用 HTTP-01 时，Let&apos;s Encrypt 会访问 80 端口。如果 NAS 的 80 端口被飞牛网关占用，请改用 DNS-01。
                    </p>
                  )}
                </div>
              </FormSection>

            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-[12px] text-muted">
                <Switch checked={form.enabled} onChange={(value) => setForm({ ...form, enabled: value })} />
                {t('common.enable')}
              </label>
              <span className="text-[11px] text-muted/70">{t('certificates.autoRenewAlways')}</span>
            </div>
          </div>
        ) : null}
      </Modal>

      {/* 证书自身的运行参数 */}
      <Modal
        open={settingsOpen}
        onClose={closeSettings}
        title={t('certificates.pageSettings')}
        size="md"
        footer={<Button variant="primary" size="sm" onClick={closeSettings}>{t('common.done')}</Button>}
      >
        {settingsEditor.draft ? (
          <div className="space-y-3">
            <label className="flex items-center gap-2 text-[12px] text-muted">
              <Switch
                checked={settingsEditor.draft.sslEnabled}
                onChange={(value) => { settingsEditor.patch({ sslEnabled: value }); }}
              />
              {t('certificates.autoRenewEnabled')}
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <NumberInput
                label={t('settings.sslRenewDays')}
                value={settingsEditor.draft.sslRenewDays}
                min={1}
                max={89}
                onChange={(value) => settingsEditor.patch({ sslRenewDays: value })}
                hint={t('certificates.renewDaysHint')}
              />
              <NumberInput
                label={t('settings.sslCheckHours')}
                value={settingsEditor.draft.sslCheckHours}
                min={1}
                max={168}
                onChange={(value) => settingsEditor.patch({ sslCheckHours: value })}
                hint={t('certificates.checkHoursHint')}
              />
              <SelectInput
                label={t('settings.acmeDirectory')}
                value={settingsEditor.draft.acmeDirectory}
                options={[
                  { value: 'letsencrypt', label: t('acme.letsencrypt') },
                  { value: 'zerossl', label: t('acme.zerossl') },
                  { value: 'google', label: t('acme.google') },
                  { value: 'buypass', label: t('acme.buypass') },
                  { value: 'custom', label: t('acme.custom') },
                ]}
                onChange={(value) => { settingsEditor.patch({ acmeDirectory: value }); }}
              />
              {settingsEditor.draft.acmeDirectory === 'custom' ? (
                <TextInput
                  label={t('settings.acmeCustomDirectory')}
                  value={settingsEditor.draft.acmeCustomDirectory}
                  onChange={(value) => { settingsEditor.patch({ acmeCustomDirectory: value }); }}
                  placeholder="https://acme.example.com/directory"
                  mono
                />
              ) : null}
              <TextInput
                label={t('settings.acmePreferredChain')}
                value={settingsEditor.draft.acmePreferredChain}
                onChange={(value) => { settingsEditor.patch({ acmePreferredChain: value }); }}
                hint={t('settings.acmePreferredChainHint')}
                mono
              />
              <TextInput
                label={t('settings.acmeEmail')}
                value={settingsEditor.draft.acmeEmail}
                onChange={(value) => { settingsEditor.patch({ acmeEmail: value }); }}
                hint={t('settings.acmeEmailHint')}
                type="email"
              />
            </div>
            <label className="flex items-center gap-2 text-[12px] text-muted">
              <Switch
                checked={settingsEditor.draft.acmeUseStaging}
                onChange={(value) => { settingsEditor.patch({ acmeUseStaging: value }); }}
              />
              {t('settings.acmeUseStaging')}
            </label>
          </div>
        ) : null}
      </Modal>

      <ConfirmDialog
        open={issuing !== null}
        title={t('certificates.issue')}
        message={t('certificates.issueConfirm')}
        confirmText={t('certificates.issue')}
        pending={busy === 'issue'}
        onClose={() => { if (busy !== 'issue') setIssuing(null); }}
        onConfirm={() => { void issue(); }}
      />

      <ConfirmDialog
        open={removing !== null}
        title={t('common.delete')}
        message={`${t('common.delete')} ${removing?.name ?? ''}?`}
        danger
        pending={busy === 'remove'}
        onClose={() => setRemoving(null)}
        onConfirm={() => { void remove(); }}
      />
    </div>
  );
}

function Meta({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <span className="text-muted/70">{label}</span>
      <p className={`truncate text-ink/80 ${mono ? 'mono' : ''}`} title={value}>{value}</p>
    </div>
  );
}
