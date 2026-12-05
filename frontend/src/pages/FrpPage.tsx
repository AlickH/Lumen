import { useCallback, useEffect, useState } from 'react';
import { Activity, ChevronDown, FileCode2, Play, Plus, RefreshCw, RotateCw, Square, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { Badge, Button, Card, ConfirmDialog, CopyButton, EmptyState, Modal, StatusDot } from '../components/ui';
import { FormSection, SelectInput, TextInput, ToggleRow } from '../components/form';
import { FrpProxyGroup } from '../components/FrpProxyEditor';
import { formatDateTime } from '../lib/format';
import { useI18n } from '../context/I18nContext';
import type { FrpInstance } from '../types';

interface FormState {
  id: string;
  name: string;
  enabled: boolean;
  autoStart: boolean;
  serverAddr: string;
  serverPort: string;
  user: string;
  token: string;
  protocol: 'tcp' | 'kcp' | 'quic' | 'websocket' | 'wss';
  tls: boolean;
  tlsServerName: string;
  proxyUrl: string;
  poolCount: string;
  logLevel: string;
}

const EMPTY_FORM: FormState = {
  id: '',
  name: '',
  enabled: true,
  autoStart: true,
  serverAddr: '',
  serverPort: '7000',
  user: '',
  token: '',
  protocol: 'tcp',
  tls: true,
  tlsServerName: '',
  proxyUrl: '',
  poolCount: '0',
  logLevel: 'info',
};


export function FrpPage() {
  const { toast } = useToast();
  const { t } = useI18n();
  const [instances, setInstances] = useState<FrpInstance[]>([]);
  const [version, setVersion] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [form, setForm] = useState<FormState | null>(null);
  const [removing, setRemoving] = useState<FrpInstance | null>(null);
  const [expanded, setExpanded] = useState<string>('');
  const [viewer, setViewer] = useState<{ title: string; content: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await api.get<{ instances: FrpInstance[]; version: { version: string } }>('frp');
      setInstances(data.instances);
      setVersion(data.version?.version || '');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => { void load(); }, 8000);
    return () => clearInterval(timer);
  }, [load]);

  const openForm = (instance?: FrpInstance) => {
    if (instance) {
      setForm({
        id: instance.id,
        name: instance.name,
        enabled: instance.enabled,
        autoStart: instance.autoStart,
        serverAddr: instance.serverAddr,
        serverPort: String(instance.serverPort),
        user: instance.user,
        token: instance.token,
        protocol: instance.protocol,
        tls: instance.tls,
        tlsServerName: instance.tlsServerName,
        proxyUrl: instance.proxyUrl,
        poolCount: String(instance.poolCount),
        logLevel: instance.logLevel,
      });
      return;
    }
    setForm({ ...EMPTY_FORM });
  };

  const save = async () => {
    if (!form) return;
    setBusy('save');
    try {
      const payload = {
        name: form.name || form.serverAddr,
        enabled: form.enabled,
        autoStart: form.autoStart,
        serverAddr: form.serverAddr,
        serverPort: Number(form.serverPort) || 7000,
        user: form.user,
        token: form.token,
        protocol: form.protocol,
        tls: form.tls,
        tlsServerName: form.tlsServerName,
        proxyUrl: form.proxyUrl,
        poolCount: Number(form.poolCount) || 0,
        logLevel: form.logLevel,
      };
      if (form.id) await api.patch(`frp/${form.id}`, payload);
      else await api.post('frp', payload);
      toast(t('frp.saved'), 'success');
      setForm(null);
      await load();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

  const action = async (instance: FrpInstance, verb: 'start' | 'stop' | 'restart' | 'reload') => {
    setBusy(`${instance.id}:${verb}`);
    try {
      await api.post(`frp/${instance.id}/${verb}`, {}, { timeoutMs: 60000 });
      const messages = {
        start: t('frp.started'),
        stop: t('frp.stopped'),
        restart: t('frp.restarted'),
        reload: t('frp.reloaded'),
      };
      toast(messages[verb], 'success');
      await load();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
      await load();
    } finally {
      setBusy('');
    }
  };

  const remove = async () => {
    if (!removing) return;
    setBusy('remove');
    try {
      await api.delete(`frp/${removing.id}`);
      toast(t('frp.deleted'), 'success');
      setRemoving(null);
      await load();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

  const showConfig = async (instance: FrpInstance) => {
    try {
      const text = await api.get<string>(`frp/${instance.id}/config`);
      setViewer({ title: `${instance.name} · ${t('frp.config')}`, content: typeof text === 'string' ? text : JSON.stringify(text, null, 2) });
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  };

  const showLogs = async (instance: FrpInstance) => {
    try {
      const data = await api.get<{ logs: Array<{ time: number; level: string; message: string }> }>(`frp/${instance.id}/logs`);
      setViewer({
        title: `${instance.name} · ${t('frp.logs')}`,
        content: data.logs.map((entry) => `${new Date(entry.time).toLocaleString()} [${entry.level}] ${entry.message}`).join('\n') || '—',
      });
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => openForm()}>
          {t('frp.add')}
        </Button>
        <Button variant="secondary" size="sm" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => { void load(); }}>
          {t('common.refresh')}
        </Button>
        {version ? <span className="ml-auto text-[11px] text-muted">{t('frp.version', { version })}</span> : null}
      </div>

      {loading ? (
        <Card className="text-sm text-muted">{t('common.loading')}</Card>
      ) : instances.length === 0 ? (
        <Card padded={false}>
          <EmptyState
            icon={<Activity className="h-5 w-5" />}
            title={t('frp.empty')}
            description={t('frp.emptyHint')}
            action={<Button variant="primary" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => openForm()}>{t('frp.add')}</Button>}
          />
        </Card>
      ) : (
        <div className="space-y-2.5">
          {instances.map((instance) => {
            const isOpen = expanded === instance.id;
            return (
              <Card key={instance.id} className="space-y-2.5">
                <div className="flex flex-wrap items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <StatusDot tone={instance.running ? 'success' : instance.status === 'error' ? 'danger' : 'muted'} pulse={instance.running} />
                      <span className="truncate text-sm font-medium text-ink">{instance.name}</span>
                      <Badge tone={instance.running ? 'success' : instance.status === 'error' ? 'danger' : 'neutral'}>
                        {instance.running ? t('frp.statusRunning') : instance.status === 'error' ? t('frp.statusError') : t('frp.statusStopped')}
                      </Badge>
                      <Badge tone="neutral">{instance.protocol.toUpperCase()}</Badge>
                      {instance.tls ? <Badge tone="accent">TLS</Badge> : null}
                    </div>
                    <p className="mt-1 break-all mono text-[11px] text-muted">
                      {instance.serverAddr}:{instance.serverPort}
                      {instance.pid ? ` · PID ${instance.pid}` : ''}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    {instance.running ? (
                      <>
                        <Button variant="ghost" size="sm" icon={<RotateCw className="h-3.5 w-3.5" />} loading={busy === `${instance.id}:reload`} onClick={() => { void action(instance, 'reload'); }}>
                          {t('frp.reload')}
                        </Button>
                        <Button variant="ghost" size="sm" icon={<RotateCw className="h-3.5 w-3.5" />} loading={busy === `${instance.id}:restart`} onClick={() => { void action(instance, 'restart'); }}>
                          {t('frp.restart')}
                        </Button>
                        <Button variant="ghost" size="sm" className="text-danger/80 hover:text-danger" icon={<Square className="h-3.5 w-3.5" />} loading={busy === `${instance.id}:stop`} onClick={() => { void action(instance, 'stop'); }}>
                          {t('frp.stop')}
                        </Button>
                      </>
                    ) : (
                      <Button variant="secondary" size="sm" icon={<Play className="h-3.5 w-3.5" />} loading={busy === `${instance.id}:start`} onClick={() => { void action(instance, 'start'); }}>
                        {t('frp.start')}
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" icon={<FileCode2 className="h-3.5 w-3.5" />} onClick={() => { void showConfig(instance); }}>
                      {t('frp.viewConfig')}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => openForm(instance)}>{t('common.edit')}</Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-danger/80 hover:text-danger"
                      icon={<Trash2 className="h-3.5 w-3.5" />}
                      onClick={() => setRemoving(instance)}
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<ChevronDown className={`h-3.5 w-3.5 transition ${isOpen ? 'rotate-180' : ''}`} />}
                      onClick={() => setExpanded(isOpen ? '' : instance.id)}
                    />
                  </div>
                </div>

                {instance.lastError ? (
                  <div className="rounded-lg border border-danger/12 bg-danger/5 px-2.5 py-1.5 text-[11px] text-danger/90">
                    {instance.lastError}
                  </div>
                ) : null}

                {isOpen ? (
                  <div className="space-y-3 border-t border-line/8 pt-2.5">
                    <FrpProxyGroup
                      instance={instance}
                      onChanged={(next) => setInstances((prev) => prev.map((item) => (item.id === next.id ? next : item)))}
                    />
                    <div className="flex flex-wrap items-center gap-3 border-t border-line/8 pt-2.5 text-[11px] text-muted">
                      <span>{t('frp.autoStart')}：{instance.autoStart ? t('common.yes') : t('common.no')}</span>
                      <span>{formatDateTime(instance.startedAt)}</span>
                      <Button variant="ghost" size="sm" onClick={() => { void showLogs(instance); }}>{t('frp.logs')}</Button>
                    </div>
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
        title={form?.id ? t('frp.edit') : t('frp.add')}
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
            <FormSection title={t('frp.server')}>
              <div className="grid gap-3 sm:grid-cols-2">
                <TextInput label={t('frp.serverAddr')} value={form.serverAddr} onChange={(value) => setForm({ ...form, serverAddr: value })} placeholder="frps.example.com" mono />
                <TextInput label={t('frp.serverPort')} value={form.serverPort} onChange={(value) => setForm({ ...form, serverPort: value })} type="number" placeholder="7000" />
                <TextInput label={t('frp.name')} value={form.name} onChange={(value) => setForm({ ...form, name: value })} placeholder="东京节点" />
                <TextInput label={t('frp.user')} value={form.user} onChange={(value) => setForm({ ...form, user: value })} placeholder="lumen" />
                <TextInput label={t('frp.token')} value={form.token} onChange={(value) => setForm({ ...form, token: value })} type="password" />
                <SelectInput
                  label={t('frp.protocol')}
                  value={form.protocol}
                  options={['tcp', 'kcp', 'quic', 'websocket', 'wss'].map((value) => ({ value, label: value.toUpperCase() }))}
                  onChange={(value) => setForm({ ...form, protocol: value as FormState['protocol'] })}
                />
                <TextInput label={t('frp.tlsServerName')} value={form.tlsServerName} onChange={(value) => setForm({ ...form, tlsServerName: value })} placeholder="frps.example.com" mono />
                <TextInput label={t('frp.poolCount')} value={form.poolCount} onChange={(value) => setForm({ ...form, poolCount: value })} type="number" />
              </div>
              <div className="mt-2 space-y-2">
                <ToggleRow label={t('frp.tls')} checked={form.tls} onChange={(value) => setForm({ ...form, tls: value })} />
                <ToggleRow label={t('common.enable')} checked={form.enabled} onChange={(value) => setForm({ ...form, enabled: value })} />
                <ToggleRow label={t('frp.autoStart')} checked={form.autoStart} onChange={(value) => setForm({ ...form, autoStart: value })} />
              </div>
            </FormSection>

          </div>
        ) : null}
      </Modal>

      <Modal
        open={viewer !== null}
        onClose={() => setViewer(null)}
        title={viewer?.title || ''}
        size="lg"
        footer={<CopyButton text={viewer?.content || ''} />}
      >
        <pre className="prose-pre max-h-[60vh] overflow-auto rounded-lg border border-line/8 bg-surface2/60 p-3 mono text-[11px] text-ink/85">
          {viewer?.content || ''}
        </pre>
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
