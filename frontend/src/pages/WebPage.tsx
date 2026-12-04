import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, Network, Plus, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { Badge, Button, Card, ConfirmDialog, EmptyState, Modal, Segmented, StatusDot, Switch } from '../components/ui';
import { FormSection, SelectInput, TextInput, ToggleRow } from '../components/form';
import { formatDateTime } from '../lib/format';
import { useI18n } from '../context/I18nContext';
import type { Certificate, RuleType, WebRule } from '../types';

interface FormState {
  id: string;
  name: string;
  enabled: boolean;
  listenHost: string;
  port: string;
  tls: boolean;
  certificateId: string;
  ruleType: RuleType;
  domain: string;
  pathPrefix: string;
  target: string;
  rewrite: boolean;
  preserveHost: boolean;
  ignoreTlsVerify: boolean;
  addXForwarded: boolean;
  addXRealIp: boolean;
  basicAuth: string;
  cors: boolean;
  websocket: boolean;
  statusCode: string;
  connectTimeoutMs: string;
}

const EMPTY_FORM: FormState = {
  id: '',
  name: '',
  enabled: true,
  listenHost: '0.0.0.0',
  port: '443',
  tls: true,
  certificateId: '',
  ruleType: 'proxy',
  domain: '',
  pathPrefix: '/',
  target: '',
  rewrite: true,
  preserveHost: false,
  ignoreTlsVerify: true,
  addXForwarded: true,
  addXRealIp: true,
  basicAuth: '',
  cors: false,
  websocket: true,
  statusCode: '302',
  connectTimeoutMs: '15000',
};

export function WebPage() {
  const { toast } = useToast();
  const { t, locale } = useI18n();
  const [rules, setRules] = useState<WebRule[]>([]);
  const [certificates, setCertificates] = useState<Certificate[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [form, setForm] = useState<FormState | null>(null);
  const [removing, setRemoving] = useState<WebRule | null>(null);

  const load = useCallback(async () => {
    try {
      const [web, certs] = await Promise.all([
        api.get<{ rules: WebRule[] }>('web'),
        api.get<{ certificates: Certificate[] }>('certificates'),
      ]);
      setRules(web.rules);
      setCertificates(certs.certificates);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const usableCertificates = useMemo(
    () => certificates.filter((item) => item.hasCertificate && item.hasKey),
    [certificates],
  );

  const openForm = (rule?: WebRule) => {
    if (rule) {
      setForm({
        id: rule.id,
        name: rule.name,
        enabled: rule.enabled,
        listenHost: rule.listenHost,
        port: String(rule.port),
        tls: rule.tls,
        certificateId: rule.certificateId,
        ruleType: rule.ruleType,
        domain: rule.domain,
        pathPrefix: rule.pathPrefix,
        target: rule.target,
        rewrite: rule.rewrite,
        preserveHost: rule.preserveHost,
        ignoreTlsVerify: rule.ignoreTlsVerify,
        addXForwarded: rule.addXForwarded,
        addXRealIp: rule.addXRealIp,
        basicAuth: rule.basicAuth,
        cors: rule.cors,
        websocket: rule.websocket,
        statusCode: String(rule.statusCode),
        connectTimeoutMs: String(rule.connectTimeoutMs),
      });
      return;
    }
    setForm({
      ...EMPTY_FORM,
      certificateId: usableCertificates[0]?.id || '',
      tls: usableCertificates.length > 0,
      port: usableCertificates.length > 0 ? '443' : '80',
    });
  };

  const save = async () => {
    if (!form) return;
    setBusy('save');
    try {
      const payload = {
        name: form.name || form.domain || `${form.listenHost}:${form.port}`,
        enabled: form.enabled,
        listenHost: form.listenHost,
        port: Number(form.port),
        tls: form.tls,
        certificateId: form.certificateId,
        ruleType: form.ruleType,
        domain: form.domain,
        pathPrefix: form.pathPrefix || '/',
        target: form.target,
        rewrite: form.rewrite,
        preserveHost: form.preserveHost,
        ignoreTlsVerify: form.ignoreTlsVerify,
        addXForwarded: form.addXForwarded,
        addXRealIp: form.addXRealIp,
        basicAuth: form.basicAuth,
        cors: form.cors,
        websocket: form.websocket,
        statusCode: Number(form.statusCode),
        connectTimeoutMs: Number(form.connectTimeoutMs),
      };
      if (form.id) await api.patch(`web/${form.id}`, payload);
      else await api.post('web', payload);
      toast(t('web.saved'), 'success');
      setForm(null);
      await load();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

  const toggle = async (rule: WebRule, enabled: boolean) => {
    try {
      await api.patch(`web/${rule.id}`, { enabled });
      await load();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
      await load();
    }
  };

  const remove = async () => {
    if (!removing) return;
    setBusy('remove');
    try {
      await api.delete(`web/${removing.id}`);
      toast(t('web.deleted'), 'success');
      setRemoving(null);
      await load();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => openForm()}>
          {t('web.add')}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          icon={<RefreshCw className="h-3.5 w-3.5" />}
          onClick={() => { void load(); }}
        >
          {t('common.refresh')}
        </Button>
        {usableCertificates.length === 0 ? <Badge tone="warning">{t('certificates.empty')}</Badge> : null}
      </div>

      {loading ? (
        <Card className="text-sm text-muted">{t('common.loading')}</Card>
      ) : rules.length === 0 ? (
        <Card padded={false}>
          <EmptyState
            icon={<Network className="h-5 w-5" />}
            title={t('web.empty')}
            description={t('web.emptyHint')}
            action={<Button variant="primary" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => openForm()}>{t('web.add')}</Button>}
          />
        </Card>
      ) : (
        <div className="space-y-2.5">
          {rules.map((rule) => {
            const certificate = certificates.find((item) => item.id === rule.certificateId);
            return (
              <Card key={rule.id} className="space-y-2.5">
                <div className="flex flex-wrap items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusDot tone={rule.enabled ? (rule.active ? 'success' : 'warning') : 'muted'} pulse={rule.active} />
                      <span className="truncate text-sm font-medium text-ink">{rule.name}</span>
                      <Badge tone={rule.tls ? 'accent' : 'neutral'}>{rule.tls ? 'HTTPS' : 'HTTP'}</Badge>
                      <Badge tone="neutral">
                        {rule.ruleType === 'proxy' ? t('web.ruleTypeProxy') : rule.ruleType === 'redirect' ? t('web.ruleTypeRedirect') : t('web.ruleTypeStatic')}
                      </Badge>
                      {rule.enabled && !rule.active ? <Badge tone="danger">{t('web.inactive')}</Badge> : null}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5 break-all mono text-[11px] text-muted">
                      <span>{rule.domain || '*'}:{rule.port}{rule.pathPrefix !== '/' ? rule.pathPrefix : ''}</span>
                      <ArrowRight className="h-3 w-3 shrink-0" />
                      <span className="truncate text-ink/70">{rule.target}</span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <Switch checked={rule.enabled} onChange={(value) => { void toggle(rule, value); }} label={t('common.enable')} />
                    <Button variant="ghost" size="sm" onClick={() => openForm(rule)}>{t('common.edit')}</Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-danger/80 hover:text-danger"
                      icon={<Trash2 className="h-3.5 w-3.5" />}
                      onClick={() => setRemoving(rule)}
                    />
                  </div>
                </div>
                <div className="grid gap-x-4 gap-y-1.5 text-[11px] sm:grid-cols-2 lg:grid-cols-4">
                  <Meta label={t('web.certificate')} value={certificate ? certificate.name : '—'} />
                  <Meta label={t('web.listen')} value={`${rule.listenHost}:${rule.port}`} mono />
                  <Meta label={t('web.requests')} value={String(rule.requests)} />
                  <Meta label={t('web.lastRequest')} value={rule.lastRequestAt ? formatDateTime(rule.lastRequestAt, locale) : '—'} />
                </div>
                {rule.listenError ? (
                  <div className="flex items-start gap-1.5 rounded-lg border border-danger/12 bg-danger/5 px-2.5 py-1.5 text-[11px] text-danger/90">
                    <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                    <span className="min-w-0 flex-1 break-all">{rule.listenError}</span>
                  </div>
                ) : null}
              </Card>
            );
          })}
        </div>
      )}

      <Modal
        open={form !== null}
        onClose={() => setForm(null)}
        title={form?.id ? t('web.edit') : t('web.add')}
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
            <FormSection title={t('web.role')}>
              <div className="space-y-3">
                <Segmented<RuleType>
                  value={form.ruleType}
                  onChange={(value) => setForm({ ...form, ruleType: value })}
                  options={[
                    { value: 'proxy', label: t('web.ruleTypeProxy') },
                    { value: 'redirect', label: t('web.ruleTypeRedirect') },
                    { value: 'static', label: t('web.ruleTypeStatic') },
                  ]}
                />
                <div className="grid gap-3 sm:grid-cols-2">
                  <TextInput label={t('web.name')} value={form.name} onChange={(value) => setForm({ ...form, name: value })} placeholder={form.domain || 'home'} />
                  <TextInput label={t('web.domain')} value={form.domain} onChange={(value) => setForm({ ...form, domain: value })} placeholder="home.example.com" hint={t('web.domainHint')} mono />
                  <TextInput label={t('web.port')} value={form.port} onChange={(value) => setForm({ ...form, port: value })} type="number" placeholder="443" />
                  <TextInput label={t('web.listenHost')} value={form.listenHost} onChange={(value) => setForm({ ...form, listenHost: value })} placeholder="0.0.0.0" mono />
                  <TextInput label={t('web.pathPrefix')} value={form.pathPrefix} onChange={(value) => setForm({ ...form, pathPrefix: value })} placeholder="/" mono />
                  {form.ruleType === 'proxy' ? (
                    <TextInput label={t('web.target')} value={form.target} onChange={(value) => setForm({ ...form, target: value })} placeholder="http://127.0.0.1:5666" hint={t('web.targetHint')} mono />
                  ) : form.ruleType === 'redirect' ? (
                    <TextInput label={t('web.targetPath')} value={form.target} onChange={(value) => setForm({ ...form, target: value })} placeholder="https://{host}{path}{args}" hint={t('web.targetPathHint')} mono />
                  ) : (
                    <TextInput label={t('web.staticPath')} value={form.target} onChange={(value) => setForm({ ...form, target: value })} placeholder="/vol1/1000/www" hint={t('web.staticPathHint')} mono />
                  )}
                </div>
              </div>
            </FormSection>

            <FormSection title="TLS">
              <div className="space-y-2">
                <ToggleRow
                  label={t('web.tls')}
                  hint={t('web.certificateHint')}
                  checked={form.tls}
                  onChange={(value) => setForm({ ...form, tls: value })}
                />
                {form.tls ? (
                  <SelectInput
                    label={t('web.certificate')}
                    value={form.certificateId}
                    options={[
                      { value: '', label: t('common.none') },
                      ...usableCertificates.map((item) => ({ value: item.id, label: `${item.name}（${item.domains.join(', ')}）` })),
                    ]}
                    onChange={(value) => setForm({ ...form, certificateId: value })}
                  />
                ) : null}
              </div>
            </FormSection>

            {form.ruleType === 'proxy' ? (
              <FormSection title={t('web.ruleTypeProxy')}>
                <div className="space-y-2">
                  <ToggleRow label={t('web.rewrite')} checked={form.rewrite} onChange={(value) => setForm({ ...form, rewrite: value })} />
                  <ToggleRow label={t('web.preserveHost')} checked={form.preserveHost} onChange={(value) => setForm({ ...form, preserveHost: value })} />
                  <ToggleRow label={t('web.ignoreTlsVerify')} checked={form.ignoreTlsVerify} onChange={(value) => setForm({ ...form, ignoreTlsVerify: value })} />
                  <ToggleRow label={t('web.addXForwarded')} checked={form.addXForwarded} onChange={(value) => setForm({ ...form, addXForwarded: value })} />
                  <ToggleRow label={t('web.addXRealIp')} checked={form.addXRealIp} onChange={(value) => setForm({ ...form, addXRealIp: value })} />
                  <ToggleRow label={t('web.websocket')} checked={form.websocket} onChange={(value) => setForm({ ...form, websocket: value })} />
                  <ToggleRow label={t('web.cors')} checked={form.cors} onChange={(value) => setForm({ ...form, cors: value })} />
                  <TextInput
                    label={t('web.basicAuth')}
                    value={form.basicAuth}
                    onChange={(value) => setForm({ ...form, basicAuth: value })}
                    placeholder={'user:password'}
                    hint={t('web.basicAuthHint')}
                    textarea
                    rows={3}
                    mono
                  />
                  <TextInput
                    label="上游超时（毫秒）"
                    value={form.connectTimeoutMs}
                    onChange={(value) => setForm({ ...form, connectTimeoutMs: value })}
                    type="number"
                  />
                </div>
              </FormSection>
            ) : null}

            {form.ruleType === 'redirect' ? (
              <FormSection title={t('web.ruleTypeRedirect')}>
                <div className="grid gap-3 sm:grid-cols-2">
                  <SelectInput
                    label={t('web.statusCode')}
                    value={form.statusCode}
                    options={[
                      { value: '301', label: '301' },
                      { value: '302', label: '302' },
                      { value: '307', label: '307' },
                      { value: '308', label: '308' },
                    ]}
                    onChange={(value) => setForm({ ...form, statusCode: value })}
                  />
                  <div className="flex items-end pb-2">
                    <ToggleRow label={t('common.enable')} checked={form.enabled} onChange={(value) => setForm({ ...form, enabled: value })} />
                  </div>
                </div>
              </FormSection>
            ) : null}

            <div className="flex flex-wrap items-center gap-4 text-[11px] text-muted">
              <label className="flex items-center gap-2">
                <Switch checked={form.enabled} onChange={(value) => setForm({ ...form, enabled: value })} />
                {t('common.enable')}
              </label>
              {form.ruleType === 'proxy' ? (
                <span className="flex items-center gap-1">
                  <ShieldCheck className="h-3 w-3" />
                  {form.tls ? 'HTTPS → 后端' : 'HTTP → 后端'}
                </span>
              ) : null}
            </div>
          </div>
        ) : null}
      </Modal>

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
