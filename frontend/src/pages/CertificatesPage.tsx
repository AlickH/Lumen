import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Download, FileKey2, Plus, RefreshCw, Sparkles, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { Badge, Button, Card, ConfirmDialog, EmptyState, Modal, Segmented, Switch } from '../components/ui';
import { FormSection, SelectInput, TextInput, ToggleRow } from '../components/form';
import { formatDate, formatDateTime } from '../lib/format';
import { useI18n } from '../context/I18nContext';
import type { Certificate, CertificateSource, DdnsProvider } from '../types';

interface FormState {
  id: string;
  name: string;
  domains: string;
  source: CertificateSource;
  challenge: 'dns-01' | 'http-01';
  provider: string;
  zone: string;
  credentials: Record<string, string>;
  keyType: 'ec-256' | 'rsa-2048';
  importPath: string;
  keyPath: string;
  certificatePem: string;
  keyPem: string;
  autoRenew: boolean;
  enabled: boolean;
}

const EMPTY_FORM: FormState = {
  id: '',
  name: '',
  domains: '',
  source: 'acme',
  challenge: 'dns-01',
  provider: 'cloudflare',
  zone: '',
  credentials: {},
  keyType: 'ec-256',
  importPath: '',
  keyPath: '',
  certificatePem: '',
  keyPem: '',
  autoRenew: true,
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
  const activeProvider = useMemo(
    () => dnsProviders.find((item) => item.id === form?.provider) || dnsProviders[0] || null,
    [dnsProviders, form?.provider],
  );

  const openForm = (certificate?: Certificate) => {
    if (certificate) {
      setForm({
        id: certificate.id,
        name: certificate.name,
        domains: certificate.domains.join('\n'),
        source: certificate.source,
        challenge: certificate.challenge,
        provider: certificate.provider || 'cloudflare',
        zone: certificate.zone,
        credentials: { ...certificate.credentials },
        keyType: certificate.keyType,
        importPath: certificate.importPath,
        keyPath: certificate.keyPath,
        certificatePem: '',
        keyPem: '',
        autoRenew: certificate.autoRenew,
        enabled: certificate.enabled,
      });
      return;
    }
    setForm({ ...EMPTY_FORM, credentials: {} });
  };

  const payloadFromForm = (state: FormState) => ({
    name: state.name,
    domains: state.domains.split('\n').map((item) => item.trim()).filter(Boolean),
    source: state.source,
    challenge: state.challenge,
    provider: state.source === 'acme' && state.challenge === 'dns-01' ? state.provider : '',
    zone: state.zone,
    credentials: state.credentials,
    keyType: state.keyType,
    importPath: state.importPath,
    keyPath: state.keyPath,
    autoRenew: state.autoRenew,
    enabled: state.enabled,
    ...(state.source === 'upload' && state.certificatePem && state.keyPem
      ? { certificatePem: state.certificatePem, keyPem: state.keyPem }
      : {}),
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
    toast(t('certificates.issueStarted'), 'info');
    try {
      await api.post(`certificates/${issuing.id}/issue`, {}, { timeoutMs: 240000 });
      toast(t('certificates.issued'), 'success');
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

  const refreshFromPath = async (certificate: Certificate) => {
    setBusy(certificate.id);
    try {
      await api.post(`certificates/${certificate.id}/refresh`, {});
      toast(t('certificates.issued'), 'success');
      await load();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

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
                    <Badge tone="neutral">
                      {certificate.source === 'acme'
                        ? t('certificates.sourceAcme')
                        : certificate.source === 'upload'
                          ? t('certificates.sourceUpload')
                          : t('certificates.sourcePath')}
                    </Badge>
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
                  {certificate.source === 'acme' ? (
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<Sparkles className="h-3.5 w-3.5" />}
                      loading={busy === 'issue' || certificate.effectiveStatus === 'pending'}
                      onClick={() => setIssuing(certificate)}
                    >
                      {t('certificates.issue')}
                    </Button>
                  ) : certificate.source === 'path' ? (
                    <Button variant="secondary" size="sm" icon={<RefreshCw className="h-3.5 w-3.5" />} loading={busy === certificate.id} onClick={() => { void refreshFromPath(certificate); }}>
                      {t('certificates.refresh')}
                    </Button>
                  ) : null}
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
            <FormSection title={t('certificates.source')}>
              <div className="space-y-3">
                <Segmented<CertificateSource>
                  value={form.source}
                  onChange={(value) => setForm({ ...form, source: value })}
                  options={[
                    { value: 'acme', label: t('certificates.sourceAcme') },
                    { value: 'upload', label: t('certificates.sourceUpload') },
                    { value: 'path', label: t('certificates.sourcePath') },
                  ]}
                />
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

            {form.source === 'acme' ? (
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
                          onChange={(value) => setForm({ ...form, provider: value, credentials: {} })}
                        />
                        <TextInput
                          label={t('certificates.zone')}
                          value={form.zone}
                          onChange={(value) => setForm({ ...form, zone: value })}
                          placeholder="example.com"
                          hint={t('ddns.zoneHint')}
                          mono
                        />
                        {(activeProvider?.credentialFields || []).map((field) => (
                          <TextInput
                            key={field.key}
                            label={field.label}
                            value={form.credentials[field.key] || ''}
                            onChange={(value) => setForm({ ...form, credentials: { ...form.credentials, [field.key]: value } })}
                            type={field.type === 'password' ? 'password' : 'text'}
                            hint={field.hint}
                          />
                        ))}
                      </div>
                    </>
                  ) : (
                    <p className="rounded-lg border border-line/8 bg-surface2/40 px-3 py-2 text-[11px] leading-relaxed text-muted">
                      使用 HTTP-01 时，Let&apos;s Encrypt 会访问 80 端口。如果 NAS 的 80 端口被飞牛网关占用，请改用 DNS-01。
                    </p>
                  )}
                </div>
              </FormSection>
            ) : null}

            {form.source === 'path' ? (
              <FormSection title={t('certificates.sourcePath')}>
                <div className="grid gap-3 sm:grid-cols-2">
                  <TextInput label={t('certificates.importPath')} value={form.importPath} onChange={(value) => setForm({ ...form, importPath: value })} placeholder="/vol1/1000/certs/fullchain.pem" mono />
                  <TextInput label={t('certificates.keyPath')} value={form.keyPath} onChange={(value) => setForm({ ...form, keyPath: value })} placeholder="/vol1/1000/certs/privkey.pem" mono />
                </div>
              </FormSection>
            ) : null}

            {form.source === 'upload' ? (
              <FormSection title={t('certificates.sourceUpload')}>
                <div className="space-y-3">
                  <TextInput label={t('certificates.uploadCertificate')} value={form.certificatePem} onChange={(value) => setForm({ ...form, certificatePem: value })} textarea rows={5} mono placeholder="-----BEGIN CERTIFICATE-----" />
                  <TextInput label={t('certificates.uploadKey')} value={form.keyPem} onChange={(value) => setForm({ ...form, keyPem: value })} textarea rows={5} mono placeholder="-----BEGIN PRIVATE KEY-----" />
                </div>
              </FormSection>
            ) : null}

            <div className="space-y-2">
              <ToggleRow label={t('certificates.autoRenew')} checked={form.autoRenew} onChange={(value) => setForm({ ...form, autoRenew: value })} />
              <label className="flex items-center gap-2 text-[12px] text-muted">
                <Switch checked={form.enabled} onChange={(value) => setForm({ ...form, enabled: value })} />
                {t('common.enable')}
              </label>
            </div>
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
