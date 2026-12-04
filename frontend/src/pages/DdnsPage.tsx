import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Globe2, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { Badge, Button, Card, ConfirmDialog, EmptyState, Modal, Segmented, Switch } from '../components/ui';
import { formatDateTime, formatRelative } from '../lib/format';
import { useI18n } from '../context/I18nContext';
import { SelectInput, TextInput } from '../components/form';
import type { DdnsProvider, DdnsRecord, DdnsRecordType, Settings } from '../types';

interface FormState {
  id: string;
  name: string;
  enabled: boolean;
  provider: string;
  zone: string;
  domain: string;
  recordType: DdnsRecordType;
  ttl: string;
  proxied: boolean;
  ipInterface: string;
  credentials: Record<string, string>;
  successKeyword: string;
  method: string;
}

const EMPTY_FORM: FormState = {
  id: '',
  name: '',
  enabled: true,
  provider: 'cloudflare',
  zone: '',
  domain: '',
  recordType: 'A',
  ttl: '600',
  proxied: false,
  ipInterface: '',
  credentials: {},
  successKeyword: '',
  method: 'GET',
};

export function DdnsPage() {
  const { toast } = useToast();
  const { t, locale } = useI18n();
  const [records, setRecords] = useState<DdnsRecord[]>([]);
  const [providers, setProviders] = useState<DdnsProvider[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [form, setForm] = useState<FormState | null>(null);
  const [removing, setRemoving] = useState<DdnsRecord | null>(null);

  const load = useCallback(async () => {
    try {
      const [list, providerList, status] = await Promise.all([
        api.get<{ records: DdnsRecord[] }>('ddns'),
        api.get<{ providers: DdnsProvider[] }>('ddns/providers'),
        api.get<{ settings: Settings }>('settings'),
      ]);
      setRecords(list.records);
      setProviders(providerList.providers);
      setSettings(status.settings);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const activeProvider = useMemo(
    () => providers.find((item) => item.id === form?.provider) || providers[0] || null,
    [providers, form?.provider],
  );

  const openForm = (record?: DdnsRecord) => {
    if (record) {
      setForm({
        id: record.id,
        name: record.name,
        enabled: record.enabled,
        provider: record.provider,
        zone: record.zone,
        domain: record.domain,
        recordType: record.recordType,
        ttl: String(record.ttl),
        proxied: record.proxied,
        ipInterface: record.ipInterface,
        credentials: { ...record.credentials },
        successKeyword: record.successKeyword,
        method: record.method || 'GET',
      });
      return;
    }
    setForm({ ...EMPTY_FORM, credentials: {} });
  };

  const save = async () => {
    if (!form) return;
    setBusy('save');
    try {
      const payload = {
        name: form.name || form.domain,
        enabled: form.enabled,
        provider: form.provider,
        zone: form.zone,
        domain: form.domain,
        recordType: form.recordType,
        ttl: Number(form.ttl) || 600,
        proxied: form.proxied,
        ipInterface: form.ipInterface,
        credentials: form.credentials,
        successKeyword: form.successKeyword,
        method: form.method,
      };
      if (form.id) await api.patch(`ddns/${form.id}`, payload);
      else await api.post('ddns', payload);
      toast(t('ddns.saved'), 'success');
      setForm(null);
      await load();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

  const syncOne = async (record: DdnsRecord) => {
    setBusy(record.id);
    try {
      await api.post(`ddns/${record.id}/sync`, {}, { timeoutMs: 90000 });
      toast(t('ddns.synced'), 'success');
      await load();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
      await load();
    } finally {
      setBusy('');
    }
  };

  const toggle = async (record: DdnsRecord, enabled: boolean) => {
    try {
      await api.patch(`ddns/${record.id}`, { enabled });
      await load();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  };

  const remove = async () => {
    if (!removing) return;
    setBusy('remove');
    try {
      await api.delete(`ddns/${removing.id}`);
      toast(t('ddns.deleted'), 'success');
      setRemoving(null);
      await load();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

  const runAll = async () => {
    setBusy('all');
    try {
      await api.post('ddns/run', {}, { timeoutMs: 120000 });
      toast(t('ddns.runAllDone'), 'success');
      await load();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

  const disabled = settings ? !settings.ddnsEnabled : false;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => openForm()}>
          {t('ddns.add')}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          icon={<RefreshCw className="h-3.5 w-3.5" />}
          loading={busy === 'all'}
          disabled={disabled}
          onClick={() => { void runAll(); }}
        >
          {t('ddns.syncAll')}
        </Button>
        {disabled ? <Badge tone="warning">{t('ddns.disabledHint')}</Badge> : null}
        <span className="ml-auto text-[11px] text-muted">
          {settings ? `${settings.ddnsIntervalSeconds}s` : ''}
        </span>
      </div>

      {loading ? (
        <Card className="text-sm text-muted">{t('common.loading')}</Card>
      ) : records.length === 0 ? (
        <Card padded={false}>
          <EmptyState
            icon={<Globe2 className="h-5 w-5" />}
            title={t('ddns.empty')}
            description={t('ddns.emptyHint')}
            action={<Button variant="primary" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => openForm()}>{t('ddns.add')}</Button>}
          />
        </Card>
      ) : (
        <div className="space-y-2.5">
          {records.map((record) => (
            <Card key={record.id} className="space-y-2.5">
              <div className="flex flex-wrap items-start gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-ink">{record.name}</span>
                    <Badge tone={record.lastResult === 'error' ? 'danger' : record.lastResult === 'ok' ? 'success' : 'neutral'}>
                      {record.lastResult === 'ok'
                        ? t('ddns.resultOk')
                        : record.lastResult === 'error'
                          ? t('ddns.resultError')
                          : t('ddns.neverRun')}
                    </Badge>
                    <Badge tone="neutral">{record.providerLabel}</Badge>
                    <Badge tone="accent">{record.recordType === 'A+AAAA' ? 'A + AAAA' : record.recordType}</Badge>
                  </div>
                  <p className="mt-1 break-all mono text-[11px] text-muted">{record.domain}</p>
                </div>
                <div className="flex items-center gap-1">
                  <Switch checked={record.enabled} onChange={(value) => { void toggle(record, value); }} label={t('common.enable')} />
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<RefreshCw className="h-3.5 w-3.5" />}
                    loading={busy === record.id}
                    onClick={() => { void syncOne(record); }}
                  >
                    {t('ddns.syncOne')}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => openForm(record)}>{t('common.edit')}</Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-danger/80 hover:text-danger"
                    icon={<Trash2 className="h-3.5 w-3.5" />}
                    onClick={() => setRemoving(record)}
                  />
                </div>
              </div>

              <div className="grid gap-x-4 gap-y-1.5 text-[11px] sm:grid-cols-2 lg:grid-cols-4">
                <Field label={t('ddns.lastIp')} value={[record.lastIp, record.lastIpV6].filter(Boolean).join(' / ') || '—'} mono />
                <Field label={t('ddns.lastRun')} value={record.lastRunAt ? formatRelative(record.lastRunAt, t) : t('ddns.neverRun')} />
                <Field label={t('ddns.changedAt')} value={record.changedAt ? formatDateTime(record.changedAt, locale) : '—'} />
                <Field label={t('ddns.ttl')} value={String(record.ttl)} />
              </div>

              {record.lastMessage ? (
                <div className={`flex items-start gap-1.5 rounded-lg px-2.5 py-1.5 text-[11px] ${record.lastResult === 'error' ? 'border border-danger/12 bg-danger/5 text-danger/90' : 'border border-line/8 bg-surface2/60 text-muted'}`}>
                  {record.lastResult === 'error' ? <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> : null}
                  <span className="min-w-0 flex-1 break-all">{record.lastMessage}</span>
                </div>
              ) : null}
            </Card>
          ))}
        </div>
      )}

      <Modal
        open={form !== null}
        onClose={() => setForm(null)}
        title={form?.id ? t('ddns.edit') : t('ddns.add')}
        size="lg"
        footer={(
          <>
            <Button variant="ghost" size="sm" onClick={() => setForm(null)}>{t('common.cancel')}</Button>
            <Button variant="primary" size="sm" loading={busy === 'save'} onClick={() => { void save(); }}>{t('common.save')}</Button>
          </>
        )}
      >
        {form ? (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <TextInput label={t('ddns.name')} value={form.name} onChange={(value) => setForm({ ...form, name: value })} placeholder={form.domain || 'home'} />
              <TextInput label={t('ddns.domain')} value={form.domain} onChange={(value) => setForm({ ...form, domain: value })} placeholder="home.example.com" hint={t('ddns.domainHint')} mono />
              <SelectInput
                label={t('ddns.provider')}
                value={form.provider}
                options={providers.map((item) => ({ value: item.id, label: item.label }))}
                onChange={(value) => setForm({ ...form, provider: value, credentials: {} })}
              />
              <TextInput label={t('ddns.zone')} value={form.zone} onChange={(value) => setForm({ ...form, zone: value })} placeholder="example.com" hint={t('ddns.zoneHint')} mono />
              <div>
                <label className="mb-1 block text-[11px] text-muted">{t('ddns.recordType')}</label>
                <Segmented<DdnsRecordType>
                  value={form.recordType}
                  onChange={(value) => setForm({ ...form, recordType: value })}
                  options={[
                    { value: 'A', label: 'A' },
                    { value: 'AAAA', label: 'AAAA' },
                    { value: 'A+AAAA', label: 'A + AAAA' },
                  ]}
                />
              </div>
              <TextInput label={t('ddns.ttl')} value={form.ttl} onChange={(value) => setForm({ ...form, ttl: value })} placeholder="600" type="number" />
            </div>

            <div className="rounded-lg border border-line/8 bg-surface2/50 p-3">
              <p className="mb-2 text-[11px] font-medium text-ink/80">{t('ddns.credentials')}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                {(activeProvider?.credentialFields || []).map((field) => (
                  <TextInput
                    key={field.key}
                    label={field.label + (field.required ? '' : `（${t('common.optional')}）`)}
                    value={form.credentials[field.key] || ''}
                    onChange={(value) => setForm({ ...form, credentials: { ...form.credentials, [field.key]: value } })}
                    type={field.type === 'password' ? 'password' : 'text'}
                    hint={field.hint}
                  />
                ))}
                {activeProvider?.id === 'callback' ? (
                  <>
                    <TextInput
                      label={t('ddns.callbackUrl')}
                      value={form.credentials.url || ''}
                      onChange={(value) => setForm({ ...form, credentials: { ...form.credentials, url: value } })}
                      placeholder="https://api.example.com/update?ip={ip}&domain={domain}"
                      mono
                    />
                    <SelectInput
                      label={t('ddns.method')}
                      value={form.credentials.method || 'GET'}
                      options={[
                        { value: 'GET', label: 'GET' },
                        { value: 'POST', label: 'POST' },
                        { value: 'PUT', label: 'PUT' },
                      ]}
                      onChange={(value) => setForm({ ...form, credentials: { ...form.credentials, method: value } })}
                    />
                    <TextInput
                      label="BasicAuth 用户名"
                      value={form.credentials.username || ''}
                      onChange={(value) => setForm({ ...form, credentials: { ...form.credentials, username: value } })}
                    />
                    <TextInput
                      label="BasicAuth 密码"
                      value={form.credentials.password || ''}
                      onChange={(value) => setForm({ ...form, credentials: { ...form.credentials, password: value } })}
                      type="password"
                    />
                    <TextInput
                      label={t('ddns.successKeyword')}
                      value={form.successKeyword}
                      onChange={(value) => setForm({ ...form, successKeyword: value })}
                    />
                  </>
                ) : null}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <TextInput
                label={t('ddns.interface')}
                value={form.ipInterface}
                onChange={(value) => setForm({ ...form, ipInterface: value })}
                placeholder="bond1-ovs"
                hint={t('ddns.interfaceHint')}
                mono
              />
              <div className="flex items-end pb-1">
                <label className="flex items-center gap-2 text-[12px] text-muted">
                  <Switch checked={form.enabled} onChange={(value) => setForm({ ...form, enabled: value })} />
                  {t('common.enable')}
                </label>
              </div>
            </div>

            {activeProvider?.supportsProxied ? (
              <label className="flex items-center gap-2 text-[12px] text-muted">
                <Switch checked={form.proxied} onChange={(value) => setForm({ ...form, proxied: value })} />
                {t('ddns.proxied')}
              </label>
            ) : null}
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


function Field({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <span className="text-muted/70">{label}</span>
      <p className={`truncate text-ink/80 ${mono ? 'mono' : ''}`} title={value}>{value}</p>
    </div>
  );
}
