import { useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { Button, ConfirmDialog } from './ui';
import { SelectInput, TextInput } from './form';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { useI18n } from '../context/I18nContext';
import type { Credential, DdnsProvider } from '../types';

/**
 * 凭据选择与就地编辑。
 * 选中的凭据直接把名称和各字段铺开显示，改完失焦即保存，不再套一层弹窗。
 */
export function CredentialPicker({
  providers,
  provider,
  value,
  onChange,
}: {
  providers: DdnsProvider[];
  provider: string;
  value: string;
  onChange: (credentialId: string) => void;
}) {
  const { t } = useI18n();
  const { toast } = useToast();
  const [credentials, setCredentials] = useState<Credential[]>([]);
  const [removing, setRemoving] = useState<Credential | null>(null);
  const [busy, setBusy] = useState(false);

  const load = async () => {
    try {
      const data = await api.get<{ credentials: Credential[] }>('credentials');
      setCredentials(data.credentials);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const matching = credentials.filter((item) => item.provider === provider);
  const activeProvider = providers.find((item) => item.id === provider);
  const current = matching.find((item) => item.id === value) || null;
  // 本地草稿：避免每敲一个字就发一次请求，失焦时整体提交。
  const [draft, setDraft] = useState<{ name: string; values: Record<string, string> } | null>(null);
  // 默认明文显示：配置要能一眼看懂，不需要额外操作才能看到密钥。
  const [revealed, setRevealed] = useState(true);

  useEffect(() => {
    setDraft(current ? { name: current.name, values: { ...current.values } } : null);
  }, [current?.id, current?.name, JSON.stringify(current?.values)]);

  const commit = async () => {
    if (!current || !draft) return;
    const changed = draft.name !== current.name
      || JSON.stringify(draft.values) !== JSON.stringify(current.values);
    if (!changed) return;
    await patch(current, { name: draft.name, values: draft.values });
  };

  const createOne = async () => {
    setBusy(true);
    try {
      const created = await api.post<{ credential: Credential }>('credentials', {
        name: activeProvider?.label || provider,
        provider,
        values: {},
      });
      setCredentials((prev) => [...prev, created.credential]);
      onChange(created.credential.id);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  // 失焦即保存，改一个字不会立刻发请求。
  const patch = async (item: Credential, next: Partial<Credential> & { values?: Record<string, string> }) => {
    const merged = { ...item, ...next, values: { ...item.values, ...(next.values || {}) } };
    setCredentials((prev) => prev.map((c) => (c.id === item.id ? merged : c)));
    try {
      const saved = await api.patch<{ credential: Credential }>(`credentials/${item.id}`, {
        name: merged.name,
        values: merged.values,
      });
      setCredentials((prev) => prev.map((c) => (c.id === item.id ? saved.credential : c)));
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
      await load();
    }
  };

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    try {
      await api.delete(`credentials/${removing.id}`);
      if (value === removing.id) onChange('');
      setRemoving(null);
      await load();
      toast(t('credentials.deleted'), 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <SelectInput
            label={t('credentials.label')}
            value={value}
            options={[
              { value: '', label: matching.length ? t('credentials.choose') : t('credentials.none') },
              ...matching.map((item) => ({ value: item.id, label: item.name })),
            ]}
            onChange={onChange}
          />
        </div>
        <Button variant="secondary" size="sm" icon={<Plus className="h-3.5 w-3.5" />} loading={busy} onClick={() => { void createOne(); }}>
          {t('credentials.add')}
        </Button>
      </div>

      {current ? (
        <div className="space-y-2 rounded-lg border border-line/10 bg-surface2/40 p-2.5">
          <div className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <TextInput
                label={t('credentials.name')}
                value={draft?.name ?? current.name}
                onChange={(next) => setDraft((d) => ({ name: next, values: d?.values ?? {} }))}
                onBlur={() => { void commit(); }}
              />
            </div>
            <Button
              variant="ghost"
              size="sm"
              className="mb-0.5 text-danger/80 hover:text-danger"
              icon={<Trash2 className="h-3.5 w-3.5" />}
              onClick={() => setRemoving(current)}
            />
          </div>
          {(activeProvider?.credentialFields || []).some((field) => field.type === 'password') ? (
            <button
              type="button"
              onClick={() => setRevealed((prev) => !prev)}
              className="text-[10px] text-muted transition hover:text-ink"
            >
              {revealed ? t('credentials.hideSecret') : t('credentials.showSecret')}
            </button>
          ) : null}
          <div className="grid gap-2 sm:grid-cols-2">
            {(activeProvider?.credentialFields || []).map((field) => (
              <TextInput
                key={field.key}
                label={field.label}
                type={field.type === 'password' && !revealed ? 'password' : 'text'}
                value={draft?.values[field.key] ?? current.values[field.key] ?? ''}
                onChange={(next) => setDraft((d) => ({ name: d?.name ?? '', values: { ...(d?.values ?? {}), [field.key]: next } }))}
                onBlur={() => { void commit(); }}
                hint={field.hint}
                mono={field.type !== 'password'}
              />
            ))}
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={removing !== null}
        title={t('common.delete')}
        message={`${t('common.delete')} ${removing?.name ?? ''}?`}
        danger
        pending={busy}
        onClose={() => setRemoving(null)}
        onConfirm={() => { void remove(); }}
      />
    </div>
  );
}
