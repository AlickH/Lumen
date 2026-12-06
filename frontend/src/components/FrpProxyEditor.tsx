import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button, ConfirmDialog, Modal, StatusDot } from './ui';
import { ListInput, SelectInput, TextInput, ToggleRow } from './form';
import { joinComma, splitComma } from '../lib/format';
import { api } from '../lib/api';
import { useI18n } from '../context/I18nContext';
import { useToast } from '../context/ToastContext';
import type { FrpInstance, FrpNamedValue, FrpProxy, FrpProxyType, FrpVisitor } from '../types';

function pairsToText(items: FrpNamedValue[] | undefined): string {
  if (!items?.length) return '';
  return items.map((item) => `${item.name}=${item.value}`).join('\n');
}

function textToPairs(text: string): FrpNamedValue[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const index = line.indexOf('=');
      return index === -1
        ? { name: line, value: '' }
        : { name: line.slice(0, index).trim(), value: line.slice(index + 1).trim() };
    })
    .filter((item) => item.name);
}

const PROXY_TYPES: FrpProxyType[] = ['tcp', 'udp', 'http', 'https', 'tcpmux', 'stcp', 'xtcp', 'sudp'];
const VISITOR_TYPES: FrpVisitor['type'][] = ['stcp', 'xtcp', 'sudp'];

export function emptyProxy(): FrpProxy {
  return {
    id: `p_${Math.random().toString(16).slice(2, 10)}`,
    name: '',
    type: 'tcp',
    enabled: true,
    localIP: '127.0.0.1',
    localPort: 0,
    remotePort: 0,
    customDomains: [],
    subdomain: '',
    locations: [],
    httpUser: '',
    httpPassword: '',
    hostHeaderRewrite: '',
    secretKey: '',
    allowUsers: [],
    useEncryption: false,
    useCompression: false,
    bandwidthLimit: '',
    bandwidthLimitMode: 'client',
    loadBalancerGroup: '',
    loadBalancerGroupKey: '',
    healthCheck: { type: '', timeoutSeconds: 3, maxFailed: 3, intervalSeconds: 10, path: '', httpHeaders: [] },
    requestHeaders: [],
    responseHeaders: [],
    metadatas: [],
  };
}

export function emptyVisitor(): FrpVisitor {
  return {
    id: `v_${Math.random().toString(16).slice(2, 10)}`,
    name: '',
    type: 'stcp',
    enabled: true,
    serverName: '',
    serverUser: '',
    secretKey: '',
    bindAddr: '127.0.0.1',
    bindPort: 0,
    useEncryption: false,
    useCompression: false,
    protocol: 'quic',
    keepTunnelOpen: false,
  };
}

function remoteSummary(proxy: FrpProxy): string {
  if (proxy.type === 'tcp' || proxy.type === 'udp') return `:${proxy.remotePort}`;
  if (proxy.customDomains.length) return proxy.customDomains.join(', ');
  if (proxy.subdomain) return `${proxy.subdomain}.*`;
  return '—';
}

export function FrpProxyGroup({
  instance,
  onChanged,
}: {
  instance: FrpInstance;
  onChanged: (next: FrpInstance) => void;
}) {
  const { t } = useI18n();
  const { toast } = useToast();
  const [proxyDraft, setProxyDraft] = useState<{ id: string; data: FrpProxy } | null>(null);
  const [visitorDraft, setVisitorDraft] = useState<{ id: string; data: FrpVisitor } | null>(null);
  const [removing, setRemoving] = useState<{ kind: 'proxy' | 'visitor'; id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const saveProxy = async () => {
    if (!proxyDraft) return;
    setBusy(true);
    try {
      const { id, data } = proxyDraft;
      const url = id ? `frp/${instance.id}/proxies/${id}` : `frp/${instance.id}/proxies`;
      const result = id
        ? await api.patch<{ instance: FrpInstance }>(url, data)
        : await api.post<{ instance: FrpInstance }>(url, data);
      onChanged(result.instance);
      setProxyDraft(null);
      toast(t('frp.proxySaved'), 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  const saveVisitor = async () => {
    if (!visitorDraft) return;
    setBusy(true);
    try {
      const { id, data } = visitorDraft;
      const url = id ? `frp/${instance.id}/visitors/${id}` : `frp/${instance.id}/visitors`;
      const result = id
        ? await api.patch<{ instance: FrpInstance }>(url, data)
        : await api.post<{ instance: FrpInstance }>(url, data);
      onChanged(result.instance);
      setVisitorDraft(null);
      toast(t('frp.visitorSaved'), 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  const doRemove = async () => {
    if (!removing) return;
    setBusy(true);
    try {
      const url = removing.kind === 'proxy'
        ? `frp/${instance.id}/proxies/${removing.id}`
        : `frp/${instance.id}/visitors/${removing.id}`;
      const result = await api.delete<{ instance: FrpInstance }>(url);
      onChanged(result.instance);
      toast(removing.kind === 'proxy' ? t('frp.proxyDeleted') : t('frp.visitorDeleted'), 'success');
      setRemoving(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <section>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted">
            {t('frp.proxies')}（{instance.proxies.length}）
          </h3>
          <Button
            variant="secondary"
            size="sm"
            icon={<Plus className="h-3.5 w-3.5" />}
            onClick={() => setProxyDraft({ id: '', data: emptyProxy() })}
          >
            {t('frp.addProxy')}
          </Button>
        </div>
        {instance.proxies.length ? (
          <div className="space-y-1.5">
            {instance.proxies.map((proxy) => {
              const status = proxy.status;
              const tone = !proxy.enabled ? 'muted' : status?.status === 'running' ? 'success' : status?.err ? 'danger' : 'warning';
              return (
                <div key={proxy.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-line/8 bg-surface2/50 px-2.5 py-1.5">
                  <StatusDot tone={tone} pulse={status?.status === 'running'} />
                  <span className="text-[12px] font-medium text-ink/90">{proxy.name || '—'}</span>
                  <span className="rounded border border-line/12 px-1 text-[10px] uppercase text-muted">{proxy.type}</span>
                  <span className="mono text-[11px] text-muted">
                    {proxy.localIP}:{proxy.localPort} → {remoteSummary(proxy)}
                  </span>
                  {status?.status ? (
                    <span className={`text-[11px] ${status.status === 'running' ? 'text-success' : 'text-warning'}`}>
                      {status.status === 'running' ? t('frp.statusRunning') : status.status === 'waiting' ? t('frp.statusWaiting') : status.status}
                    </span>
                  ) : null}
                  <div className="ml-auto flex items-center gap-1">
                    <Button variant="ghost" size="sm" onClick={() => setProxyDraft({ id: proxy.id, data: { ...proxy } })}>
                      {t('common.edit')}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-danger/80 hover:text-danger"
                      icon={<Trash2 className="h-3.5 w-3.5" />}
                      onClick={() => setRemoving({ kind: 'proxy', id: proxy.id, name: proxy.name })}
                    />
                  </div>
                  {status?.err ? <span className="w-full break-all text-[11px] text-danger/80">{status.err}</span> : null}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="rounded-lg border border-dashed border-line/12 px-2.5 py-2 text-[11px] text-muted/70">
            {t('frp.noProxies')}
          </p>
        )}
      </section>

      <section>
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted">
            {t('frp.visitors')}（{instance.visitors.length}）
          </h3>
          <Button
            variant="ghost"
            size="sm"
            icon={<Plus className="h-3.5 w-3.5" />}
            onClick={() => setVisitorDraft({ id: '', data: emptyVisitor() })}
          >
            {t('frp.addVisitor')}
          </Button>
        </div>
        {instance.visitors.length ? (
          <div className="space-y-1.5">
            {instance.visitors.map((visitor) => (
              <div key={visitor.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-line/8 bg-surface2/50 px-2.5 py-1.5">
                <span className="text-[12px] font-medium text-ink/90">{visitor.name || '—'}</span>
                <span className="rounded border border-line/12 px-1 text-[10px] uppercase text-muted">{visitor.type}</span>
                <span className="mono text-[11px] text-muted">{visitor.bindAddr}:{visitor.bindPort} ← {visitor.serverName || '—'}</span>
                <div className="ml-auto flex items-center gap-1">
                  <Button variant="ghost" size="sm" onClick={() => setVisitorDraft({ id: visitor.id, data: { ...visitor } })}>
                    {t('common.edit')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-danger/80 hover:text-danger"
                    icon={<Trash2 className="h-3.5 w-3.5" />}
                    onClick={() => setRemoving({ kind: 'visitor', id: visitor.id, name: visitor.name })}
                  />
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[11px] text-muted/70">{t('common.none')}</p>
        )}
      </section>

      <Modal
        open={proxyDraft !== null}
        onClose={() => setProxyDraft(null)}
        title={proxyDraft?.id ? t('frp.editProxy') : t('frp.addProxy')}
        size="lg"
        footer={(
          <>
            <Button variant="ghost" size="sm" onClick={() => setProxyDraft(null)}>{t('common.cancel')}</Button>
            <Button variant="primary" size="sm" loading={busy} onClick={() => { void saveProxy(); }}>{t('common.save')}</Button>
          </>
        )}
      >
        {proxyDraft ? (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <TextInput label={t('frp.proxyName')} value={proxyDraft.data.name} mono
                onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, name: value } })} placeholder="nas-web" />
              <SelectInput label={t('frp.proxyType')} value={proxyDraft.data.type}
                options={PROXY_TYPES.map((value) => ({ value, label: value.toUpperCase() }))}
                onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, type: value as FrpProxyType } })} />
              <TextInput label={t('frp.localIp')} value={proxyDraft.data.localIP} mono
                onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, localIP: value } })} />
              <TextInput label={t('frp.localPort')} type="number" value={String(proxyDraft.data.localPort || '')}
                onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, localPort: Number(value) || 0 } })} />
              {proxyDraft.data.type === 'tcp' || proxyDraft.data.type === 'udp' ? (
                <TextInput label={t('frp.remotePort')} type="number" value={String(proxyDraft.data.remotePort || '')}
                  onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, remotePort: Number(value) || 0 } })} />
              ) : null}
              {['http', 'https', 'tcpmux'].includes(proxyDraft.data.type) ? (
                <>
                  <ListInput label={t('frp.customDomains')} mono hint={t('frp.customDomainsHint')}
                    value={proxyDraft.data.customDomains}
                    parse={splitComma}
                    format={joinComma}
                    onChange={(customDomains) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, customDomains } })} />
                  <TextInput label={t('frp.subdomain')} mono value={proxyDraft.data.subdomain}
                    onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, subdomain: value } })} />
                  <TextInput label={t('frp.httpUser')} value={proxyDraft.data.httpUser}
                    onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, httpUser: value } })} />
                  <TextInput label={t('frp.httpPassword')} type="password" value={proxyDraft.data.httpPassword}
                    onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, httpPassword: value } })} />
                  <TextInput label={t('frp.hostHeaderRewrite')} mono value={proxyDraft.data.hostHeaderRewrite}
                    onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, hostHeaderRewrite: value } })} />
                </>
              ) : null}
              {['stcp', 'xtcp', 'sudp'].includes(proxyDraft.data.type) ? (
                <>
                  <TextInput label={t('frp.secretKey')} type="password" value={proxyDraft.data.secretKey}
                    onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, secretKey: value } })} />
                  <ListInput label={t('frp.allowUsers')} mono
                    value={proxyDraft.data.allowUsers}
                    parse={splitComma}
                    format={joinComma}
                    onChange={(allowUsers) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, allowUsers } })} />
                </>
              ) : null}
            </div>
            {['http', 'https', 'tcpmux'].includes(proxyDraft.data.type) ? (
              <div className="grid gap-2 sm:grid-cols-2">
                <ListInput
                  label={t('frp.requestHeaders')}
                  value={proxyDraft.data.requestHeaders}
                  parse={textToPairs}
                  format={pairsToText}
                  onChange={(requestHeaders) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, requestHeaders } })}
                  textarea
                  rows={3}
                  hint={t('frp.headerHint')}
                  mono
                />
                <ListInput
                  label={t('frp.responseHeaders')}
                  value={proxyDraft.data.responseHeaders}
                  parse={textToPairs}
                  format={pairsToText}
                  onChange={(responseHeaders) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, responseHeaders } })}
                  textarea
                  rows={3}
                  hint={t('frp.headerHint')}
                  mono
                />
              </div>
            ) : null}
            <div className="space-y-2 rounded-lg border border-line/8 bg-surface2/50 p-2.5">
              <p className="text-[11px] font-medium text-ink/80">{t('frp.advancedProxy')}</p>
              <div className="grid gap-2 sm:grid-cols-2">
                <TextInput label={t('frp.bandwidthLimit')} value={proxyDraft.data.bandwidthLimit} placeholder="1MB" mono
                  onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, bandwidthLimit: value } })} />
                <SelectInput label={t('frp.bandwidthLimitMode')} value={proxyDraft.data.bandwidthLimitMode || 'client'}
                  options={[
                    { value: 'client', label: t('frp.limitOnClient') },
                    { value: 'server', label: t('frp.limitOnServer') },
                  ]}
                  onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, bandwidthLimitMode: value as 'client' | 'server' } })} />
                <TextInput label={t('frp.loadBalancerGroup')} value={proxyDraft.data.loadBalancerGroup || ''} mono
                  onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, loadBalancerGroup: value } })} hint={t('frp.loadBalancerHint')} />
                <TextInput label={t('frp.loadBalancerGroupKey')} value={proxyDraft.data.loadBalancerGroupKey || ''} mono
                  onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, loadBalancerGroupKey: value } })} />
                <SelectInput label={t('frp.healthCheckType')} value={proxyDraft.data.healthCheck?.type || ''}
                  options={[
                    { value: '', label: t('common.none') },
                    { value: 'tcp', label: 'TCP' },
                    { value: 'http', label: 'HTTP' },
                  ]}
                  onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, healthCheck: { ...(proxyDraft.data.healthCheck || { timeoutSeconds: 3, maxFailed: 3, intervalSeconds: 10, path: '', httpHeaders: [] }), type: value as '' | 'tcp' | 'http' } } })} />
                {proxyDraft.data.healthCheck?.type ? (
                  <>
                    <TextInput label={t('frp.healthCheckInterval')} type="number" value={String(proxyDraft.data.healthCheck.intervalSeconds || 10)}
                      onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, healthCheck: { ...proxyDraft.data.healthCheck, intervalSeconds: Number(value) || 10 } } })} />
                    <TextInput label={t('frp.healthCheckTimeout')} type="number" value={String(proxyDraft.data.healthCheck.timeoutSeconds || 3)}
                      onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, healthCheck: { ...proxyDraft.data.healthCheck, timeoutSeconds: Number(value) || 3 } } })} />
                    <TextInput label={t('frp.healthCheckMaxFailed')} type="number" value={String(proxyDraft.data.healthCheck.maxFailed || 3)}
                      onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, healthCheck: { ...proxyDraft.data.healthCheck, maxFailed: Number(value) || 3 } } })} />
                    {proxyDraft.data.healthCheck.type === 'http' ? (
                      <TextInput label={t('frp.healthCheckPath')} value={proxyDraft.data.healthCheck.path || ''} placeholder="/healthz" mono
                        onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, healthCheck: { ...proxyDraft.data.healthCheck, path: value } } })} />
                    ) : null}
                  </>
                ) : null}
              </div>
              <ListInput
                label={t('frp.metadatas')}
                value={proxyDraft.data.metadatas}
                parse={textToPairs}
                format={pairsToText}
                onChange={(metadatas) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, metadatas } })}
                textarea
                rows={2}
                hint={t('frp.metadatasHint')}
                mono
              />
            </div>
            <ToggleRow label={t('frp.enabled')} checked={proxyDraft.data.enabled}
              onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, enabled: value } })} />
            <ToggleRow label={t('frp.useEncryption')} checked={proxyDraft.data.useEncryption}
              onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, useEncryption: value } })} />
            <ToggleRow label={t('frp.useCompression')} checked={proxyDraft.data.useCompression}
              onChange={(value) => setProxyDraft({ ...proxyDraft, data: { ...proxyDraft.data, useCompression: value } })} />
          </div>
        ) : null}
      </Modal>

      <Modal
        open={visitorDraft !== null}
        onClose={() => setVisitorDraft(null)}
        title={visitorDraft?.id ? t('frp.editVisitor') : t('frp.addVisitor')}
        size="md"
        footer={(
          <>
            <Button variant="ghost" size="sm" onClick={() => setVisitorDraft(null)}>{t('common.cancel')}</Button>
            <Button variant="primary" size="sm" loading={busy} onClick={() => { void saveVisitor(); }}>{t('common.save')}</Button>
          </>
        )}
      >
        {visitorDraft ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <TextInput label={t('frp.proxyName')} mono value={visitorDraft.data.name}
              onChange={(value) => setVisitorDraft({ ...visitorDraft, data: { ...visitorDraft.data, name: value } })} />
            <SelectInput label={t('frp.proxyType')} value={visitorDraft.data.type}
              options={VISITOR_TYPES.map((value) => ({ value, label: value.toUpperCase() }))}
              onChange={(value) => setVisitorDraft({ ...visitorDraft, data: { ...visitorDraft.data, type: value as FrpVisitor['type'] } })} />
            <TextInput label={t('frp.serverName')} mono value={visitorDraft.data.serverName}
              onChange={(value) => setVisitorDraft({ ...visitorDraft, data: { ...visitorDraft.data, serverName: value } })} />
            <TextInput label={t('frp.secretKey')} type="password" value={visitorDraft.data.secretKey}
              onChange={(value) => setVisitorDraft({ ...visitorDraft, data: { ...visitorDraft.data, secretKey: value } })} />
            <TextInput label={t('frp.bindAddr')} mono value={visitorDraft.data.bindAddr}
              onChange={(value) => setVisitorDraft({ ...visitorDraft, data: { ...visitorDraft.data, bindAddr: value } })} />
            <TextInput label={t('frp.bindPort')} type="number" value={String(visitorDraft.data.bindPort || '')}
              onChange={(value) => setVisitorDraft({ ...visitorDraft, data: { ...visitorDraft.data, bindPort: Number(value) || 0 } })} />
            {visitorDraft.data.type === 'xtcp' ? (
              <>
                <SelectInput
                  label={t('frp.visitorProtocol')}
                  value={visitorDraft.data.protocol || 'quic'}
                  options={[{ value: 'quic', label: 'QUIC' }, { value: 'kcp', label: 'KCP' }]}
                  onChange={(value) => setVisitorDraft({ ...visitorDraft, data: { ...visitorDraft.data, protocol: value as 'quic' | 'kcp' } })}
                />
                <ToggleRow
                  label={t('frp.keepTunnelOpen')}
                  checked={Boolean(visitorDraft.data.keepTunnelOpen)}
                  onChange={(value) => setVisitorDraft({ ...visitorDraft, data: { ...visitorDraft.data, keepTunnelOpen: value } })}
                />
              </>
            ) : null}
          </div>
        ) : null}
      </Modal>

      <ConfirmDialog
        open={removing !== null}
        title={t('common.delete')}
        message={`${t('common.delete')} ${removing?.name || ''}?`}
        danger
        pending={busy}
        onClose={() => setRemoving(null)}
        onConfirm={() => { void doRemove(); }}
      />
    </div>
  );
}
