import { useEffect, useState } from 'react';
import { Button, Modal, Segmented } from './ui';
import { ListInput, TextInput, ToggleRow } from './form';
import { joinComma, splitComma } from '../lib/format';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { useI18n } from '../context/I18nContext';
import type { RuleType, WebRule, WebSubrule } from '../types';

export function SubruleEditor({
  open,
  listenerId,
  initial,
  onClose,
  onSaved,
}: {
  open: boolean;
  listenerId: string;
  initial: WebSubrule | null;
  onClose: () => void;
  onSaved: (rule: WebRule) => void;
}) {
  const { t } = useI18n();
  const { toast } = useToast();
  const [draft, setDraft] = useState<WebSubrule | null>(initial);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setDraft(initial);
  }, [initial]);

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    try {
      const payload = {
        name: draft.name || draft.domains[0] || '',
        enabled: draft.enabled,
        domains: draft.domains,
        pathPrefix: draft.pathPrefix || '/',
        target: draft.target,
        ruleType: draft.ruleType,
        rewrite: draft.rewrite,
        preserveHost: draft.preserveHost,
        ignoreTlsVerify: draft.ignoreTlsVerify,
        addXForwarded: draft.addXForwarded,
        addXRealIp: draft.addXRealIp,
        basicAuth: draft.basicAuth,
        cors: draft.cors,
        websocket: draft.websocket,
        statusCode: draft.statusCode,
        connectTimeoutMs: draft.connectTimeoutMs,
      };
      const result = draft.id
        ? await api.patch<{ rule: WebRule }>(`web/${listenerId}/subrules/${draft.id}`, payload)
        : await api.post<{ rule: WebRule }>(`web/${listenerId}/subrules`, payload);
      toast(t('web.subSaved'), 'success');
      onSaved(result.rule);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open && draft !== null}
      onClose={onClose}
      title={draft?.id ? t('web.editSubrule') : t('web.addSubrule')}
      size="lg"
      footer={(
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" size="sm" loading={busy} onClick={() => { void save(); }}>{t('common.save')}</Button>
        </>
      )}
    >
      {draft ? (
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <TextInput label={t('web.subName')} value={draft.name} onChange={(value) => setDraft({ ...draft, name: value })} placeholder="fnos" />
            <ListInput
              label={t('web.domains')}
              value={draft.domains}
              parse={(text) => splitComma(text).map((item) => item.toLowerCase())}
              format={joinComma}
              onChange={(domains) => setDraft({ ...draft, domains })}
              placeholder="fnos.example.com, fn.example.com"
              hint={t('web.domainsHint')}
              mono
            />
            <TextInput
              label={t('web.pathPrefix')}
              value={draft.pathPrefix}
              onChange={(value) => setDraft({ ...draft, pathPrefix: value })}
              placeholder="/"
              mono
            />
            <TextInput
              label={draft.ruleType === 'redirect' ? t('web.targetPath') : draft.ruleType === 'static' ? t('web.staticPath') : t('web.target')}
              value={draft.target}
              onChange={(value) => setDraft({ ...draft, target: value })}
              placeholder={draft.ruleType === 'redirect' ? 'https://{host}{path}{args}' : draft.ruleType === 'static' ? '/vol1/1000/www' : 'http://127.0.0.1:5666'}
              mono
            />
          </div>

          <div>
            <p className="mb-1.5 text-[11px] text-muted">{t('web.role')}</p>
            <Segmented<RuleType>
              value={draft.ruleType}
              onChange={(value) => setDraft({ ...draft, ruleType: value })}
              options={[
                { value: 'proxy', label: t('web.ruleTypeProxy') },
                { value: 'redirect', label: t('web.ruleTypeRedirect') },
                { value: 'static', label: t('web.ruleTypeStatic') },
              ]}
            />
          </div>

          {draft.ruleType === 'proxy' ? (
            <div className="space-y-2">
              <ToggleRow label={t('web.rewrite')} hint={t('web.rewriteHint')} checked={draft.rewrite} onChange={(value) => setDraft({ ...draft, rewrite: value })} />
              <ToggleRow label={t('web.preserveHost')} checked={draft.preserveHost} onChange={(value) => setDraft({ ...draft, preserveHost: value })} />
              <ToggleRow label={t('web.ignoreTlsVerify')} checked={draft.ignoreTlsVerify} onChange={(value) => setDraft({ ...draft, ignoreTlsVerify: value })} />
              <ToggleRow label={t('web.addXForwarded')} checked={draft.addXForwarded} onChange={(value) => setDraft({ ...draft, addXForwarded: value })} />
              <ToggleRow label={t('web.addXRealIp')} checked={draft.addXRealIp} onChange={(value) => setDraft({ ...draft, addXRealIp: value })} />
              <ToggleRow label={t('web.websocket')} checked={draft.websocket} onChange={(value) => setDraft({ ...draft, websocket: value })} />
              <ToggleRow label={t('web.cors')} checked={draft.cors} onChange={(value) => setDraft({ ...draft, cors: value })} />
              <TextInput
                label={t('web.basicAuth')}
                value={draft.basicAuth}
                onChange={(value) => setDraft({ ...draft, basicAuth: value })}
                placeholder="user:password"
                hint={t('web.basicAuthHint')}
                textarea
                rows={2}
                mono
              />
            </div>
          ) : null}

          <ToggleRow label={t('common.enable')} checked={draft.enabled} onChange={(value) => setDraft({ ...draft, enabled: value })} />
        </div>
      ) : null}
    </Modal>
  );
}
