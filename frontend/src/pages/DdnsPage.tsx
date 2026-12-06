import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronDown, Globe2, KeyRound, Play, Plus, RefreshCw, Settings2, Trash2, Zap } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { Badge, Button, Card, ConfirmDialog, EmptyState, Modal, Segmented, Switch } from '../components/ui';
import { ListInput, SelectInput, TextInput } from '../components/form';
import { CredentialPicker } from '../components/CredentialPicker';
import { formatRelative, joinLines, splitLines } from '../lib/format';
import { useI18n } from '../context/I18nContext';
import type { Credential, DdnsProfile, DdnsProvider, DdnsRecord, DdnsRecordType, IpSource, Settings } from '../types';

interface ProfileForm {
  id: string;
  name: string;
  provider: string;
  credentialId: string;
  ipv4: IpSourceForm;
  ipv6: IpSourceForm;
  enabled: boolean;
}

interface IpSourceForm {
  mode: 'sources' | 'interface' | 'router' | 'command';
  command: string;
  interface: string;
  routerHost: string;
  routerPort: string;
  routerUser: string;
  routerPassword: string;
  routerCommand: string;
}

const EMPTY_IP_SOURCE: IpSourceForm = {
  mode: 'sources',
  command: '',
  interface: '',
  routerHost: '',
  routerPort: '22',
  routerUser: '',
  routerPassword: '',
  routerCommand: '',
};

interface RecordForm {
  profileId: string;
  id: string;
  domain: string;
  zone: string;
  recordType: DdnsRecordType;
  ttl: string;
  proxied: boolean;
  enabled: boolean;
  remark: string;
}

const EMPTY_PROFILE: ProfileForm = {
  id: '',
  name: '',
  provider: 'aliyun',
  credentialId: '',
  ipv4: { ...EMPTY_IP_SOURCE },
  ipv6: { ...EMPTY_IP_SOURCE },
  enabled: true,
};

function toIpForm(source: IpSource | undefined): IpSourceForm {
  if (!source) return { ...EMPTY_IP_SOURCE };
  return {
    mode: source.mode,
    command: source.command || '',
    interface: source.interface || '',
    routerHost: source.router?.host || '',
    routerPort: String(source.router?.port || 22),
    routerUser: source.router?.username || '',
    routerPassword: source.router?.password || '',
    routerCommand: source.router?.command || '',
  };
}

function toIpPayload(form: IpSourceForm) {
  return {
    mode: form.mode,
    command: form.command,
    interface: form.interface,
    router: {
      host: form.routerHost,
      port: Number(form.routerPort) || 22,
      username: form.routerUser,
      password: form.routerPassword,
      command: form.routerCommand,
    },
  };
}

function describeSource(source: IpSource | undefined, t: (key: string) => string): string {
  if (!source) return t('ddns.ipModeSources');
  if (source.mode === 'command') return source.command || t('ddns.ipModeCommand');
  if (source.mode === 'interface') return source.interface || t('ddns.ipModeInterface');
  if (source.mode === 'router') return source.router?.host || t('ddns.ipModeRouter');
  return t('ddns.ipModeSources');
}

function IpSourceEditor({
  label,
  value,
  onChange,
  onPreview,
  previewing,
  preview,
  sourcesList,
}: {
  label: string;
  value: IpSourceForm;
  onChange: (next: IpSourceForm) => void;
  onPreview: () => void;
  previewing: boolean;
  preview: string;
  sourcesList: string[];
}) {
  const { t } = useI18n();
  return (
    <div className="rounded-lg border border-line/8 bg-surface/40 p-2.5">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-[11px] font-medium text-ink/85">{label}</span>
        <Segmented<'sources' | 'interface' | 'router' | 'command'>
          value={value.mode}
          onChange={(mode) => onChange({ ...value, mode })}
          size="sm"
          options={[
            { value: 'sources', label: t('ddns.ipModeSources') },
            { value: 'interface', label: t('ddns.ipModeInterface') },
            { value: 'router', label: t('ddns.ipModeRouter') },
            { value: 'command', label: t('ddns.ipModeCommand') },
          ]}
        />
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          icon={<Play className="h-3 w-3" />}
          loading={previewing}
          onClick={onPreview}
        >
          {t('ddns.previewIp')}
        </Button>
      </div>
      {preview ? (
        <p className={`mb-2 break-all rounded border px-2 py-1 mono text-[11px] ${
          preview.startsWith('✗')
            ? 'border-danger/20 bg-danger/5 text-danger/90'
            : 'border-accent/20 bg-accent/5 text-accent'
        }`}>
          {preview}
        </p>
      ) : null}
      {value.mode === 'command' ? (
        <TextInput
          label={t('ddns.ipCommand')}
          value={value.command}
          onChange={(next) => onChange({ ...value, command: next })}
          placeholder="curl -s -4 https://ip.3322.net"
          hint={t('ddns.ipCommandHint')}
          mono
        />
      ) : value.mode === 'interface' ? (
        <TextInput
          label={t('ddns.interface')}
          value={value.interface}
          onChange={(next) => onChange({ ...value, interface: next })}
          placeholder="bond1-ovs"
          hint={t('ddns.interfaceHint')}
          mono
        />
      ) : value.mode === 'router' ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <TextInput label={t('ddns.routerHost')} value={value.routerHost} mono
            onChange={(next) => onChange({ ...value, routerHost: next })} placeholder="192.168.31.1" />
          <TextInput label={t('ddns.routerPort')} type="number" value={value.routerPort}
            onChange={(next) => onChange({ ...value, routerPort: next })} placeholder="22" />
          <TextInput label={t('ddns.routerUser')} value={value.routerUser}
            onChange={(next) => onChange({ ...value, routerUser: next })} placeholder="root" />
          <TextInput label={t('ddns.routerPassword')} type="password" value={value.routerPassword}
            onChange={(next) => onChange({ ...value, routerPassword: next })} />
          <TextInput label={t('ddns.routerCommand')} value={value.routerCommand} mono
            onChange={(next) => onChange({ ...value, routerCommand: next })}
            placeholder="ubus call network.interface.wan status"
            hint={t('ddns.routerCommandHint')} />
        </div>
      ) : (
        <div className="space-y-1">
          <p className="text-[10px] text-muted/70">{t('ddns.ipSourcesHint')}</p>
          <div className="space-y-0.5">
            {(value.mode === 'sources' ? sourcesList : []).map((url) => (
              <p key={url} className="break-all mono text-[10px] text-muted/85">· {url}</p>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

export function DdnsPage() {
  const { toast } = useToast();
  const { t } = useI18n();
  const [profiles, setProfiles] = useState<DdnsProfile[]>([]);
  const [providers, setProviders] = useState<DdnsProvider[]>([]);
  const [, setCredentials] = useState<Credential[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [expanded, setExpanded] = useState('');
  const [profileForm, setProfileForm] = useState<ProfileForm | null>(null);
  const [recordForm, setRecordForm] = useState<RecordForm | null>(null);
  const [removingProfile, setRemovingProfile] = useState<DdnsProfile | null>(null);
  const [removingRecord, setRemovingRecord] = useState<{ profile: DdnsProfile; record: DdnsRecord } | null>(null);
  const [profileTab, setProfileTab] = useState<'basic' | 'provider' | 'ip' | 'records'>('basic');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsDraft, setSettingsDraft] = useState<Settings | null>(null);
  const [detected, setDetected] = useState('');
  const [ipPreview, setIpPreview] = useState<{ ipv4: string; ipv6: string }>({ ipv4: '', ipv6: '' });

  const load = useCallback(async () => {
    try {
      const [list, providerList, status, credList] = await Promise.all([
        api.get<{ profiles: DdnsProfile[] }>('ddns'),
        api.get<{ providers: DdnsProvider[] }>('ddns/providers'),
        api.get<{ settings: Settings }>('settings'),
        api.get<{ credentials: Credential[] }>('credentials'),
      ]);
      setProfiles(list.profiles);
      setProviders(providerList.providers);
      setSettings(status.settings);
      setCredentials(credList.credentials);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void load();
  }, [load]);

  const disabled = settings ? !settings.ddnsEnabled : false;

  const openProfile = (profile?: DdnsProfile) => {
    setProfileTab('basic');
    setIpPreview({ ipv4: '', ipv6: '' });
    if (profile) {
      setProfileForm({
        id: profile.id,
        name: profile.name,
        provider: profile.provider,
        credentialId: profile.credentialId,
        ipv4: toIpForm(profile.ipv4),
        ipv6: toIpForm(profile.ipv6),
        enabled: profile.enabled,
      });
      return;
    }
    setProfileForm({ ...EMPTY_PROFILE });
  };

  const saveProfile = async () => {
    if (!profileForm) return;
    setBusy('profile');
    try {
      const payload = {
        name: profileForm.name,
        provider: profileForm.provider,
        credentialId: profileForm.credentialId,
        ipv4: toIpPayload(profileForm.ipv4),
        ipv6: toIpPayload(profileForm.ipv6),
        enabled: profileForm.enabled,
      };
      if (profileForm.id) await api.patch(`ddns/${profileForm.id}`, payload);
      else {
        const created = await api.post<{ profile: DdnsProfile }>('ddns', { ...payload, records: [] });
        setExpanded(created.profile.id);
      }
      toast(t('ddns.profileSaved'), 'success');
      setProfileForm(null);
      await load();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

  const removeProfile = async () => {
    if (!removingProfile) return;
    setBusy('removeProfile');
    try {
      await api.delete(`ddns/${removingProfile.id}`);
      toast(t('ddns.profileDeleted'), 'success');
      setRemovingProfile(null);
      await load();
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

  const openRecord = (profile: DdnsProfile, record?: DdnsRecord) => {
    if (record) {
      setRecordForm({
        profileId: profile.id,
        id: record.id,
        domain: record.domain,
        zone: record.zone,
        recordType: record.recordType,
        ttl: String(record.ttl),
        proxied: record.proxied,
        enabled: record.enabled,
        remark: record.remark || '',
      });
      return;
    }
    setRecordForm({
      profileId: profile.id,
      id: '',
      domain: '',
      zone: profile.records[0]?.zone || '',
      recordType: 'A',
      ttl: String(profile.minTtl || 600),
      proxied: false,
      enabled: true,
      remark: '',
    });
  };

  const saveRecord = async () => {
    if (!recordForm) return;
    setBusy('record');
    try {
      const payload = {
        domain: recordForm.domain,
        zone: recordForm.zone,
        recordType: recordForm.recordType,
        ttl: Number(recordForm.ttl) || 600,
        proxied: recordForm.proxied,
        enabled: recordForm.enabled,
        remark: recordForm.remark,
      };
      const result = recordForm.id
        ? await api.patch<{ profile: DdnsProfile }>(`ddns/${recordForm.profileId}/records/${recordForm.id}`, payload)
        : await api.post<{ profile: DdnsProfile }>(`ddns/${recordForm.profileId}/records`, payload);
      setProfiles((prev) => prev.map((item) => (item.id === result.profile.id ? result.profile : item)));
      toast(t('ddns.recordSaved'), 'success');
      setRecordForm(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

  const removeRecord = async () => {
    if (!removingRecord) return;
    setBusy('removeRecord');
    try {
      const result = await api.delete<{ profile: DdnsProfile }>(
        `ddns/${removingRecord.profile.id}/records/${removingRecord.record.id}`,
      );
      setProfiles((prev) => prev.map((item) => (item.id === result.profile.id ? result.profile : item)));
      toast(t('ddns.recordDeleted'), 'success');
      setRemovingRecord(null);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

  const syncProfile = async (profile: DdnsProfile) => {
    setBusy(profile.id);
    try {
      await api.post(`ddns/${profile.id}/sync`, {}, { timeoutMs: 120000 });
      await load();
      toast(t('ddns.synced'), 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
      await load();
    } finally {
      setBusy('');
    }
  };

  const toggleRecord = async (profile: DdnsProfile, record: DdnsRecord, enabled: boolean) => {
    try {
      const result = await api.patch<{ profile: DdnsProfile }>(
        `ddns/${profile.id}/records/${record.id}`, { enabled },
      );
      setProfiles((prev) => prev.map((item) => (item.id === result.profile.id ? result.profile : item)));
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  };

  const runAll = async () => {
    setBusy('all');
    try {
      await api.post('ddns/run', {}, { timeoutMs: 180000 });
      await load();
      toast(t('ddns.runAllDone'), 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy('');
    }
  };

  const profileRecords = useMemo(
    () => profiles.find((item) => item.id === profileForm?.id)?.records || [],
    [profiles, profileForm?.id],
  );

  // 按当前填写的方式实际取一次地址，先确认再保存。
  const previewIp = async (form: ProfileForm, family: 4 | 6) => {
    setBusy(family === 4 ? 'preview4' : 'preview6');
    try {
      const source = toIpPayload(family === 4 ? form.ipv4 : form.ipv6);
      const result = await api.post<{ ip: string; source: string }>(
        'ip/detect',
        { family, ...source },
        { timeoutMs: 60000 },
      );
      setIpPreview((prev) => ({ ...prev, [family === 4 ? 'ipv4' : 'ipv6']: `${result.ip}（${result.source}）` }));
    } catch (error) {
      setIpPreview((prev) => ({
        ...prev,
        [family === 4 ? 'ipv4' : 'ipv6']: `✗ ${error instanceof Error ? error.message : String(error)}`,
      }));
    } finally {
      setBusy('');
    }
  };

  const openSettings = () => {
    setSettingsDraft(settings ? { ...settings } : null);
    setDetected('');
    setSettingsOpen(true);
  };

  const patchSettings = async (patch: Partial<Settings>) => {
    if (!settingsDraft) return;
    const merged = { ...settingsDraft, ...patch };
    setSettingsDraft(merged);
    try {
      const result = await api.patch<{ settings: Settings }>('settings', patch);
      setSettings(result.settings);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
      await load();
    }
  };

  const detectNow = async (family: 4 | 6) => {
    setBusy(family === 4 ? 'detect4' : 'detect6');
    try {
      const result = await api.post<{ ip: string; source: string }>('ip/detect', { family }, { timeoutMs: 40000 });
      setDetected(`IPv${family}: ${result.ip}（${result.source}）`);
    } catch (error) {
      setDetected(`IPv${family}: ✗ ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setBusy('');
    }
  };

  const activeProvider = useMemo(
    () => providers.find((item) => item.id === profileForm?.provider) || null,
    [providers, profileForm?.provider],
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => openProfile()}>
          {t('ddns.addProfile')}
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
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto"
          icon={<Settings2 className="h-3.5 w-3.5" />}
          onClick={openSettings}
        >
          {t('common.pageSettings')}
        </Button>
      </div>

      {loading ? (
        <Card className="text-sm text-muted">{t('common.loading')}</Card>
      ) : profiles.length === 0 ? (
        <Card padded={false}>
          <EmptyState
            icon={<Globe2 className="h-5 w-5" />}
            title={t('ddns.empty')}
            description={t('ddns.emptyHint')}
            action={<Button variant="primary" size="sm" icon={<Plus className="h-3.5 w-3.5" />} onClick={() => openProfile()}>{t('ddns.addProfile')}</Button>}
          />
        </Card>
      ) : (
        <div className="space-y-2.5">
          {profiles.map((profile) => {
            const isOpen = expanded === profile.id;
            const errors = profile.records.filter((item) => item.lastResult === 'error').length;
            return (
              <Card key={profile.id} className="space-y-2.5">
                <div className="flex flex-wrap items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <KeyRound className="h-3.5 w-3.5 shrink-0 text-muted/70" />
                      <span className="truncate text-sm font-medium text-ink">{profile.name}</span>
                      <Badge tone="neutral">{profile.providerLabel}</Badge>
                      <Badge tone="neutral">{t('ddns.domainCount', { count: profile.records.length })}</Badge>
                      {errors ? <Badge tone="danger">{t('ddns.failedCount', { count: errors })}</Badge> : null}
                      {profile.lastResult === 'ok' ? <Badge tone="success">{t('ddns.resultOk')}</Badge> : null}
                    </div>
                    <p className="mt-1 break-all mono text-[11px] text-muted">
                      IPv4：{describeSource(profile.ipv4, t)}
                      {' · '}IPv6：{describeSource(profile.ipv6, t)}
                      {profile.lastIp ? ` · ${profile.lastIp}` : ''}
                      {profile.lastRunAt ? ` · ${formatRelative(profile.lastRunAt, t)}` : ''}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1">
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<RefreshCw className="h-3.5 w-3.5" />}
                      loading={busy === profile.id}
                      onClick={() => { void syncProfile(profile); }}
                    >
                      {t('ddns.syncOne')}
                    </Button>
                    <Button variant="ghost" size="sm" onClick={() => openProfile(profile)}>{t('ddns.editProfile')}</Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-danger/80 hover:text-danger"
                      icon={<Trash2 className="h-3.5 w-3.5" />}
                      onClick={() => setRemovingProfile(profile)}
                    />
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={<ChevronDown className={`h-3.5 w-3.5 transition ${isOpen ? 'rotate-180' : ''}`} />}
                      onClick={() => setExpanded(isOpen ? '' : profile.id)}
                    />
                  </div>
                </div>

                {profile.lastMessage ? (
                  <div className={`rounded-lg px-2.5 py-1.5 text-[11px] ${profile.lastResult === 'error' ? 'border border-danger/12 bg-danger/5 text-danger/90' : 'border border-line/8 bg-surface2/60 text-muted'}`}>
                    {profile.lastMessage}
                  </div>
                ) : null}

                {isOpen ? (
                  <div className="space-y-2 border-t border-line/8 pt-2.5">
                    <div className="flex items-center justify-between">
                      <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted">
                        {t('ddns.records')}（{profile.records.length}）
                      </h3>
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<Plus className="h-3.5 w-3.5" />}
                        onClick={() => openRecord(profile)}
                      >
                        {t('ddns.addRecord')}
                      </Button>
                    </div>
                    {profile.records.length ? (
                      <div className="space-y-1.5">
                        {profile.records.map((record) => (
                          <div key={record.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-line/8 bg-surface2/50 px-2.5 py-1.5">
                            <span className="text-[12px] font-medium text-ink/90">{record.domain}</span>
                            <span className="rounded border border-line/12 px-1 text-[10px] text-muted">
                              {record.recordType === 'A+AAAA' ? 'A + AAAA' : record.recordType}
                            </span>
                            <span className="text-[10px] text-muted/70">TTL {record.ttl}</span>
                            {record.remark ? <span className="text-[11px] text-muted/70">{record.remark}</span> : null}
                            <span className={`text-[11px] ${record.lastResult === 'error' ? 'text-danger/80' : 'text-muted'}`}>
                              {record.lastResult === 'ok'
                                ? t('ddns.resultOk')
                                : record.lastResult === 'error'
                                  ? t('ddns.resultError')
                                  : t('ddns.neverRun')}
                            </span>
                            <div className="ml-auto flex items-center gap-1">
                              <Switch checked={record.enabled} onChange={(value) => { void toggleRecord(profile, record, value); }} />
                              <Button variant="ghost" size="sm" onClick={() => openRecord(profile, record)}>{t('common.edit')}</Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="text-danger/80 hover:text-danger"
                                icon={<Trash2 className="h-3.5 w-3.5" />}
                                onClick={() => setRemovingRecord({ profile, record })}
                              />
                            </div>
                            {record.lastMessage ? (
                              <span className={`w-full break-all text-[11px] ${record.lastResult === 'error' ? 'text-danger/80' : 'text-muted/70'}`}>
                                {record.lastMessage}
                              </span>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="rounded-lg border border-dashed border-line/12 px-2.5 py-2 text-[11px] text-muted/70">
                        {t('ddns.noRecords')}
                      </p>
                    )}
                  </div>
                ) : null}
              </Card>
            );
          })}
        </div>
      )}

      {/* 主配置：IP 获取方式 + DNS 服务商 */}
      {/* 动态域名自身的运行参数 */}
      <Modal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title={t('ddns.pageSettings')}
        size="lg"
        footer={<Button variant="primary" size="sm" onClick={() => setSettingsOpen(false)}>{t('common.done')}</Button>}
      >
        {settingsDraft ? (
          <div className="space-y-4">
            <label className="flex items-center gap-2 text-[12px] text-muted">
              <Switch
                checked={settingsDraft.ddnsEnabled}
                onChange={(value) => { void patchSettings({ ddnsEnabled: value }); }}
              />
              {t('settings.ddnsEnabled')}
            </label>

            <div className="grid gap-3 sm:grid-cols-2">
              <TextInput
                label={t('settings.ddnsInterval')}
                value={String(settingsDraft.ddnsIntervalSeconds)}
                onChange={(value) => { void patchSettings({ ddnsIntervalSeconds: Number(value) || 300 }); }}
                type="number"
                hint={t('ddns.intervalHint')}
              />
              <TextInput
                label={t('settings.confirmRounds')}
                value={String(settingsDraft.ddnsConfirmRounds ?? 2)}
                onChange={(value) => { void patchSettings({ ddnsConfirmRounds: Number(value) || 2 }); }}
                type="number"
                hint={t('settings.confirmRoundsHint')}
              />
            </div>

            <div className="space-y-2 rounded-lg border border-line/8 bg-surface2/50 p-3">
              <p className="text-[11px] font-medium text-ink/80">{t('ddns.ipSources')}</p>
              <p className="text-[10px] leading-relaxed text-muted/70">{t('settings.ipSourcesHint')}</p>
              <ListInput
                label="IPv4"
                value={settingsDraft.ipSourcesV4}
                parse={splitLines}
                format={joinLines}
                onChange={(ipSourcesV4) => { void patchSettings({ ipSourcesV4 }); }}
                textarea
                rows={4}
                mono
              />
              <ListInput
                label="IPv6"
                value={settingsDraft.ipSourcesV6}
                parse={splitLines}
                format={joinLines}
                onChange={(ipSourcesV6) => { void patchSettings({ ipSourcesV6 }); }}
                textarea
                rows={3}
                mono
              />
              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" size="sm" icon={<Zap className="h-3.5 w-3.5" />} loading={busy === 'detect4'} onClick={() => { void detectNow(4); }}>
                  {t('ddns.testDetect')} IPv4
                </Button>
                <Button variant="secondary" size="sm" icon={<Zap className="h-3.5 w-3.5" />} loading={busy === 'detect6'} onClick={() => { void detectNow(6); }}>
                  {t('ddns.testDetect')} IPv6
                </Button>
              </div>
              {detected ? <p className="break-all mono text-[11px] text-accent">{detected}</p> : null}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <TextInput
                label={t('settings.ipInterface')}
                value={settingsDraft.ipInterface}
                onChange={(value) => { void patchSettings({ ipInterface: value }); }}
                placeholder="bond1-ovs"
                hint={t('settings.ipInterfaceHint')}
                mono
              />
              <TextInput
                label={t('settings.publicIpOverride')}
                value={settingsDraft.publicIpOverride}
                onChange={(value) => { void patchSettings({ publicIpOverride: value }); }}
                hint={t('settings.publicIpOverrideHint')}
                mono
              />
            </div>
          </div>
        ) : null}
      </Modal>

      {/* 主配置：按 Tab 组织 */}
      <Modal
        open={profileForm !== null}
        onClose={() => setProfileForm(null)}
        title={profileForm?.id ? t('ddns.editProfile') : t('ddns.addProfile')}
        size="lg"
        footer={(
          <>
            <Button variant="ghost" size="sm" onClick={() => setProfileForm(null)}>{t('common.cancel')}</Button>
            <Button variant="primary" size="sm" loading={busy === 'profile'} onClick={() => { void saveProfile(); }}>{t('common.save')}</Button>
          </>
        )}
      >
        {profileForm ? (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-1 border-b border-line/8">
              {([
                ['basic', t('ddns.tabBasic')],
                ['provider', t('ddns.tabProvider')],
                ['ip', t('ddns.tabIp')],
                ['records', t('ddns.tabRecords')],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setProfileTab(key)}
                  className={`-mb-px border-b-2 px-3 py-2 text-[12px] transition ${
                    profileTab === key
                      ? 'border-accent text-ink'
                      : 'border-transparent text-muted hover:text-ink'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            {profileTab === 'basic' ? (
              <div className="space-y-3">
                <TextInput
                  label={t('ddns.profileName')}
                  value={profileForm.name}
                  onChange={(value) => setProfileForm({ ...profileForm, name: value })}
                  placeholder={activeProvider?.label || ''}
                />
                <label className="flex items-center gap-2 text-[12px] text-muted">
                  <Switch checked={profileForm.enabled} onChange={(value) => setProfileForm({ ...profileForm, enabled: value })} />
                  {t('common.enable')}
                </label>
              </div>
            ) : null}

            {profileTab === 'provider' ? (
              <div className="space-y-3">
                <SelectInput
                  label={t('ddns.provider')}
                  value={profileForm.provider}
                  options={providers.map((item) => ({ value: item.id, label: item.label }))}
                  onChange={(value) => setProfileForm({ ...profileForm, provider: value, credentialId: '' })}
                />
                <CredentialPicker
                  providers={providers}
                  provider={profileForm.provider}
                  value={profileForm.credentialId}
                  onChange={(credentialId) => setProfileForm({ ...profileForm, credentialId })}
                />
              </div>
            ) : null}

            {profileTab === 'ip' ? (
              <div className="space-y-3">
                <p className="text-[10px] leading-relaxed text-muted/70">{t('ddns.ipVariableHint')}</p>
                <IpSourceEditor
                  label="IPv4"
                  value={profileForm.ipv4}
                  onChange={(ipv4) => setProfileForm({ ...profileForm, ipv4 })}
                  onPreview={() => { void previewIp(profileForm, 4); }}
                  previewing={busy === 'preview4'}
                  preview={ipPreview.ipv4}
                  sourcesList={settings?.ipSourcesV4 || []}
                />
                <IpSourceEditor
                  label="IPv6"
                  value={profileForm.ipv6}
                  onChange={(ipv6) => setProfileForm({ ...profileForm, ipv6 })}
                  onPreview={() => { void previewIp(profileForm, 6); }}
                  previewing={busy === 'preview6'}
                  preview={ipPreview.ipv6}
                  sourcesList={settings?.ipSourcesV6 || []}
                />
              </div>
            ) : null}

            {profileTab === 'records' ? (
              profileForm.id ? (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-muted">{t('ddns.records')}（{profileRecords.length}）</span>
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={<Plus className="h-3.5 w-3.5" />}
                      onClick={() => {
                        const profile = profiles.find((item) => item.id === profileForm.id);
                        // 叠加在配置弹窗之上，不关闭主面板，避免丢失未保存的改动。
                        if (profile) openRecord(profile);
                      }}
                    >
                      {t('ddns.addRecord')}
                    </Button>
                  </div>
                  {profileRecords.length ? (
                    <div className="space-y-1.5">
                      {profileRecords.map((record) => (
                        <div key={record.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-line/8 bg-surface2/50 px-2.5 py-1.5">
                          <span className="text-[12px] text-ink/90">{record.domain}</span>
                          <span className="rounded border border-line/12 px-1 text-[10px] text-muted">
                            {record.recordType === 'A+AAAA' ? 'A + AAAA' : record.recordType}
                          </span>
                          <span className="text-[10px] text-muted/70">TTL {record.ttl}</span>
                          <div className="ml-auto flex items-center gap-1">
                            <Switch
                              checked={record.enabled}
                              onChange={(enabled) => {
                                const profile = profiles.find((item) => item.id === profileForm.id);
                                if (profile) void toggleRecord(profile, record, enabled);
                              }}
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="rounded-lg border border-dashed border-line/12 px-2.5 py-2 text-[11px] text-muted/70">
                      {t('ddns.noRecords')}
                    </p>
                  )}
                  <p className="text-[10px] leading-relaxed text-muted/60">{t('ddns.recordsTabHint')}</p>
                </div>
              ) : (
                <p className="rounded-lg border border-line/8 bg-surface2/50 px-3 py-2 text-[11px] leading-relaxed text-muted">
                  {t('ddns.saveFirstHint')}
                </p>
              )
            ) : null}
          </div>
        ) : null}
      </Modal>

      {/* 域名记录：只填域名本身 */}
      <Modal
        open={recordForm !== null}
        onClose={() => setRecordForm(null)}
        title={recordForm?.id ? t('ddns.editRecord') : t('ddns.addRecord')}
        size="md"
        footer={(
          <>
            <Button variant="ghost" size="sm" onClick={() => setRecordForm(null)}>{t('common.cancel')}</Button>
            <Button variant="primary" size="sm" loading={busy === 'record'} onClick={() => { void saveRecord(); }}>{t('common.save')}</Button>
          </>
        )}
      >
        {recordForm ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <TextInput
              label={t('ddns.domain')}
              value={recordForm.domain}
              onChange={(value) => setRecordForm({ ...recordForm, domain: value })}
              placeholder="home.example.com"
              hint={t('ddns.domainHint')}
              mono
            />
            <TextInput
              label={t('ddns.zone')}
              value={recordForm.zone}
              onChange={(value) => setRecordForm({ ...recordForm, zone: value })}
              placeholder="example.com"
              hint={t('ddns.zoneHint')}
              mono
            />
            <div>
              <p className="mb-1.5 text-[11px] text-muted">{t('ddns.recordType')}</p>
              <Segmented<DdnsRecordType>
                value={recordForm.recordType}
                onChange={(value) => setRecordForm({ ...recordForm, recordType: value })}
                options={[
                  { value: 'A', label: 'A' },
                  { value: 'AAAA', label: 'AAAA' },
                  { value: 'A+AAAA', label: 'A + AAAA' },
                ]}
              />
            </div>
            <TextInput
              label={t('ddns.ttl')}
              value={recordForm.ttl}
              onChange={(value) => setRecordForm({ ...recordForm, ttl: value })}
              type="number"
              hint={t('ddns.ttlHint')}
            />
            <TextInput
              label={t('ddns.remark')}
              value={recordForm.remark}
              onChange={(value) => setRecordForm({ ...recordForm, remark: value })}
              placeholder={t('common.optional')}
            />
            <div className="flex items-end pb-2">
              <label className="flex items-center gap-2 text-[12px] text-muted">
                <Switch checked={recordForm.enabled} onChange={(value) => setRecordForm({ ...recordForm, enabled: value })} />
                {t('common.enable')}
              </label>
            </div>
          </div>
        ) : null}
      </Modal>

      <ConfirmDialog
        open={removingProfile !== null}
        title={t('common.delete')}
        message={`${t('common.delete')} ${removingProfile?.name ?? ''}? ${removingProfile ? t('ddns.deleteProfileHint', { count: removingProfile.records.length }) : ''}`}
        danger
        pending={busy === 'removeProfile'}
        onClose={() => setRemovingProfile(null)}
        onConfirm={() => { void removeProfile(); }}
      />

      <ConfirmDialog
        open={removingRecord !== null}
        title={t('common.delete')}
        message={`${t('common.delete')} ${removingRecord?.record.domain ?? ''}?`}
        danger
        pending={busy === 'removeRecord'}
        onClose={() => setRemovingRecord(null)}
        onConfirm={() => { void removeRecord(); }}
      />
    </div>
  );
}
