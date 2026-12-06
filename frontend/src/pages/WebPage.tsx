import { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowRight, ChevronDown, Network, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { Badge, Button, Card, ConfirmDialog, EmptyState, Modal, StatusDot, Switch } from '../components/ui';
import { SelectInput, TextInput, ToggleRow } from '../components/form';
import { SubruleEditor } from '../components/WebSubruleEditor';
import { useI18n } from '../context/I18nContext';
import type { Certificate, Settings, WebRule, WebSubrule } from '../types';

interface ListenerForm {
  id: string;
  name: string;
  enabled: boolean;
  listenHost: string;
  port: string;
  tls: boolean;
  certificateId: string;
}

const EMPTY_SUBRULE: WebSubrule = {
  id: '',
  name: '',
  enabled: true,
  domains: [],
  pathPrefix: '/',
  target: '',
  ruleType: 'proxy',
  rewrite: false,
  preserveHost: false,
  ignoreTlsVerify: true,
  addXForwarded: true,
  addXRealIp: true,
  basicAuth: '',
  cors: false,
  websocket: true,
  statusCode: 302,
  connectTimeoutMs: 15000,
};

const EMPTY_LISTENER: ListenerForm = {
  id: '',
  name: '',
  enabled: true,
  listenHost: '0.0.0.0',
  port: '443',
  tls: true,
  certificateId: '',
};

export function WebPage() {
  const { toast } = useToast();
  const { t } = useI18n();
  const [rules, setRules] = useState<WebRule[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [certificates, setCertificates] = useState<Certificate[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [form, setForm] = useState<ListenerForm | null>(null);
  const [removing, setRemoving] = useState<WebRule | null>(null);
  const [expanded, setExpanded] = useState<string>('');
  const [editingSub, setEditingSub] = useState<{ listenerId: string; sub: WebSubrule } | null>(null);

  const load = useCallback(async () => {
    try {
      const [web, certs, cfg] = await Promise.all([
        api.get<{ rules: WebRule[] }>('web'),
        api.get<{ certificates: Certificate[] }>('certificates'),
        api.get<{ settings: Settings }>('settings'),
      ]);
      setRules(web.rules);
      setCertificates(certs.certificates);
      setSettings(cfg.settings);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const usable = useMemo(
    () => certificates.filter((item) => item.hasCertificate && item.hasKey),
    [certificates],
  );

  const patchSettings = async (patch: Partial<Settings>) => {
    setSettings((prev) => (prev ? { ...prev, ...patch } : prev));
    try {
      const result = await api.patch<{ settings: Settings }>('settings', patch);
      setSettings(result.settings);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
      await load();
    }
  };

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
      });
      return;
    }
    setForm({
      ...EMPTY_LISTENER,
      tls: usable.length > 0,
      port: usable.length > 0 ? '443' : '80',
      certificateId: usable[0]?.id || '',
    });
  };

  const save = async () => {
    if (!form) return;
    setBusy('save');
    try {
      const payload = {
        name: form.name || `${form.listenHost}:${form.port}`,
        enabled: form.enabled,
        listenHost: form.listenHost,
        port: Number(form.port),
        tls: form.tls,
        certificateId: form.certificateId,
      };
      if (form.id) await api.patch(`web/${form.id}`, payload);
      else await api.post('web', { ...payload, subrules: [] });
      toast(t('web.saved'), 'success');
      const created = !form.id;
      setForm(null);
      await load();
      if (created) setExpanded('');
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

  const removeSub = async (listenerId: string, sub: WebSubrule) => {
    try {
      const result = await api.delete<{ rule: WebRule }>(`web/${listenerId}/subrules/${sub.id}`);
      setRules((prev) => prev.map((item) => (item.id === result.rule.id ? result.rule : item)));
      toast(t('web.subDeleted'), 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  };

  const toggleSub = async (listenerId: string, sub: WebSubrule, enabled: boolean) => {
    try {
      const result = await api.patch<{ rule: WebRule }>(`web/${listenerId}/subrules/${sub.id}`, { enabled });
      setRules((prev) => prev.map((item) => (item.id === result.rule.id ? result.rule : item)));
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => openForm()}>
          {t('web.add')}
        </Button>
        <Button variant="secondary" size="sm" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => { void load(); }}>
          {t('common.refresh')}
        </Button>
        {usable.length === 0 ? <Badge tone="warning">{t('certificates.empty')}</Badge> : null}
        {settings ? (
          <label className="ml-auto flex items-center gap-2 text-[11px] text-muted">
            <Switch checked={settings.webEnabled} onChange={(value) => { void patchSettings({ webEnabled: value }); }} />
            {t('settings.webEnabled')}
          </label>
        ) : null}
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
            const isOpen = expanded === rule.id;
            const certificate = certificates.find((item) => item.id === rule.certificateId);
            const enabledSubs = rule.subrules.filter((sub) => sub.enabled).length;
            return (
              <Card key={rule.id} className="space-y-2.5">
                <div className="flex flex-wrap items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusDot tone={rule.enabled ? (rule.active ? 'success' : 'warning') : 'muted'} pulse={rule.active} />
                      <span className="truncate text-sm font-medium text-ink">{rule.name}</span>
                      <Badge tone={rule.tls ? 'accent' : 'neutral'}>{rule.tls ? 'HTTPS' : 'HTTP'}</Badge>
                      <Badge tone="neutral">{t('web.subruleCount', { count: rule.subrules.length })}</Badge>
                      {rule.enabled && !rule.active ? <Badge tone="danger">{t('web.inactive')}</Badge> : null}
                    </div>
                    <p className="mt-1 break-all mono text-[11px] text-muted">
                      {rule.listenHost}:{rule.port} · {certificate ? certificate.name : (rule.tls ? t('web.noCertificate') : '—')}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    <Switch checked={rule.enabled} onChange={(value) => { void toggle(rule, value); }} label={t('common.enable')} />
                    <Button variant="ghost" size="sm" onClick={() => openForm(rule)}>{t('web.editListener')}</Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-danger/80 hover:text-danger"
                      icon={<Trash2 className="h-3.5 w-3.5" />}
                      onClick={() => setRemoving(rule)}
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<ChevronDown className={`h-3.5 w-3.5 transition ${isOpen ? 'rotate-180' : ''}`} />}
                      onClick={() => setExpanded(isOpen ? '' : rule.id)}
                    />
                  </div>
                </div>

                <div className="grid gap-x-4 gap-y-1.5 text-[11px] sm:grid-cols-3">
                  <Meta label={t('web.requests')} value={String(rule.requests)} />
                  <Meta label={t('web.enabledSubrules')} value={`${enabledSubs}/${rule.subrules.length}`} />
                  <Meta label={t('web.listen')} value={`${rule.listenHost}:${rule.port}`} mono />
                </div>

                {rule.listenError ? (
                  <div className="flex items-start gap-1.5 rounded-lg border border-danger/12 bg-danger/5 px-2.5 py-1.5 text-[11px] text-danger/90">
                    <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />
                    <span className="min-w-0 flex-1 break-all">{rule.listenError}</span>
                  </div>
                ) : null}

                {isOpen ? (
                  <div className="space-y-2 border-t border-line/8 pt-2.5">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted">
                        {t('web.subrules')}（{rule.subrules.length}）
                      </h3>
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<Plus className="h-3.5 w-3.5" />}
                        onClick={() => setEditingSub({ listenerId: rule.id, sub: EMPTY_SUBRULE })}
                      >
                        {t('web.addSubrule')}
                      </Button>
                    </div>
                    {rule.subrules.length ? (
                      <div className="space-y-1.5">
                        {rule.subrules.map((sub) => (
                          <div key={sub.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-line/8 bg-surface2/50 px-2.5 py-1.5">
                            <StatusDot tone={sub.enabled ? (sub.status ? 'danger' : 'success') : 'muted'} />
                            <span className="text-[12px] font-medium text-ink/90">{sub.name}</span>
                            <span className="min-w-0 break-all mono text-[11px] text-muted">
                              {sub.domains.join(', ') || '*'}
                              {sub.pathPrefix !== '/' ? sub.pathPrefix : ''}
                            </span>
                            <ArrowRight className="h-3 w-3 shrink-0 text-muted/60" />
                            <span className="min-w-0 break-all mono text-[11px] text-ink/70">{sub.target}</span>
                            <span className="ml-auto text-[10px] text-muted/70">{sub.requests || 0}</span>
                            <div className="flex items-center gap-1">
                              <Switch checked={sub.enabled} onChange={(value) => { void toggleSub(rule.id, sub, value); }} />
                              <Button variant="ghost" size="sm" onClick={() => setEditingSub({ listenerId: rule.id, sub })}>{t('common.edit')}</Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="text-danger/80 hover:text-danger"
                                icon={<Trash2 className="h-3.5 w-3.5" />}
                                onClick={() => { void removeSub(rule.id, sub); }}
                              />
                            </div>
                            {sub.status ? <span className="w-full break-all text-[11px] text-danger/80">{sub.status}</span> : null}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="rounded-lg border border-dashed border-line/12 px-2.5 py-2 text-[11px] text-muted/70">
                        {t('web.noSubrules')}
                      </p>
                    )}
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
        title={form?.id ? t('web.editListener') : t('web.add')}
        size="md"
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
              <TextInput label={t('web.name')} value={form.name} onChange={(value) => setForm({ ...form, name: value })} placeholder="主站" />
              <TextInput label={t('web.port')} value={form.port} onChange={(value) => setForm({ ...form, port: value })} type="number" placeholder="443" />
              <TextInput label={t('web.listenHost')} value={form.listenHost} onChange={(value) => setForm({ ...form, listenHost: value })} placeholder="0.0.0.0" mono />
              <div className="flex items-end pb-2">
                <ToggleRow label={t('web.tls')} checked={form.tls} onChange={(value) => setForm({ ...form, tls: value })} />
              </div>
            </div>
            {form.tls ? (
              <SelectInput
                label={t('web.certificate')}
                value={form.certificateId}
                options={[{ value: '', label: t('common.none') }, ...usable.map((item) => ({ value: item.id, label: `${item.name}（${item.domains.join(', ')}）` }))]}
                onChange={(value) => setForm({ ...form, certificateId: value })}
              />
            ) : null}
            <ToggleRow label={t('common.enable')} checked={form.enabled} onChange={(value) => setForm({ ...form, enabled: value })} />
            {!form.id ? <p className="text-[11px] leading-relaxed text-muted/80">{t('web.listenerHint')}</p> : null}
          </div>
        ) : null}
      </Modal>

      <SubruleEditor
        open={editingSub !== null}
        listenerId={editingSub?.listenerId || ''}
        initial={editingSub?.sub || null}
        onClose={() => setEditingSub(null)}
        onSaved={(rule) => {
          setRules((prev) => prev.map((item) => (item.id === rule.id ? rule : item)));
          setEditingSub(null);
          setExpanded(rule.id);
        }}
      />

      <ConfirmDialog
        open={removing !== null}
        title={t('common.delete')}
        message={`${t('common.delete')} ${removing?.name ?? ''}? ${removing ? t('web.deleteListenerHint', { count: removing.subrules.length }) : ''}`}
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
