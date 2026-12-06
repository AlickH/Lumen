import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import type { Settings } from '../types';

const SAVE_DELAY_MS = 500;

// 设置项改动立即体现在界面上，网络写入合并到停顿之后：
// 逐字符 PATCH 会反复写盘，并让依赖设置的定时调度不断重置。
export function useSettingsEditor({
  onError,
  onSaved,
}: {
  onError: (message: string) => void;
  onSaved?: (settings: Settings) => void;
}) {
  const [draft, setDraft] = useState<Settings | null>(null);
  const pending = useRef<Partial<Settings>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;

  const flush = useCallback(() => {
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    const patch = pending.current;
    pending.current = {};
    if (!Object.keys(patch).length) return chain.current;
    chain.current = chain.current.then(async () => {
      try {
        const result = await api.patch<{ settings: Settings }>('settings', patch);
        onSavedRef.current?.(result.settings);
      } catch (error) {
        onErrorRef.current(error instanceof Error ? error.message : String(error));
      }
    });
    return chain.current;
  }, []);

  const patch = useCallback((partial: Partial<Settings>) => {
    setDraft((previous) => (previous ? { ...previous, ...partial } : previous));
    pending.current = { ...pending.current, ...partial };
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      void flush();
    }, SAVE_DELAY_MS);
  }, [flush]);

  const open = useCallback((settings: Settings) => {
    pending.current = {};
    if (timer.current) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    setDraft({ ...settings });
  }, []);

  const close = useCallback(async () => {
    await flush();
    setDraft(null);
  }, [flush]);

  // 弹窗还开着就离开页面时，把未提交的改动发出去，避免静默丢失。
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
    const patch = pending.current;
    if (Object.keys(patch).length) void api.patch('settings', patch).catch(() => {});
  }, []);

  return { draft, open, close, patch, flush };
}
