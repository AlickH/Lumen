import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Pause, Play, RefreshCw, ScrollText, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useToast } from '../context/ToastContext';
import { Badge, Button, Card, EmptyState, SearchInput, Segmented } from '../components/ui';
import { useI18n } from '../context/I18nContext';
import type { LogEntry } from '../types';

const LEVEL_TONE: Record<string, 'neutral' | 'accent' | 'warning' | 'danger'> = {
  debug: 'neutral',
  info: 'accent',
  warning: 'warning',
  error: 'danger',
};

export function LogsPage() {
  const { toast } = useToast();
  const { t, locale } = useI18n();
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [level, setLevel] = useState<'all' | 'info' | 'warning' | 'error' | 'debug'>('all');
  const [source, setSource] = useState('all');
  const [search, setSearch] = useState('');
  const [paused, setPaused] = useState(false);
  const [following, setFollowing] = useState(true);
  const sinceRef = useRef(0);
  const inFlight = useRef(false);
  const boxRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async (reset: boolean) => {
    // 定时轮询与手动刷新共用 since，允许并发会把同一批日志追加两遍。
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const data = await api.get<{ entries: LogEntry[]; latestId: number }>(`logs?since=${reset ? 0 : sinceRef.current}&limit=500`);
      setEntries((previous) => {
        if (reset) return data.entries;
        if (!data.entries.length) return previous;
        const seen = new Set(previous.map((entry) => entry.id));
        return [...previous, ...data.entries.filter((entry) => !seen.has(entry.id))].slice(-1500);
      });
      sinceRef.current = reset ? data.latestId : Math.max(sinceRef.current, data.latestId);
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    } finally {
      inFlight.current = false;
    }
  }, [toast]);

  useEffect(() => {
    void load(true);
  }, [load]);

  useEffect(() => {
    if (paused) return;
    const timer = setInterval(() => { void load(false); }, 3000);
    return () => clearInterval(timer);
  }, [load, paused]);

  const sources = useMemo(() => Array.from(new Set(entries.map((entry) => entry.source))), [entries]);

  const filtered = useMemo(
    () => entries.filter((entry) => {
      if (level !== 'all' && entry.level !== level) return false;
      if (source !== 'all' && entry.source !== source) return false;
      if (search && !entry.message.toLowerCase().includes(search.toLowerCase())) return false;
      return true;
    }),
    [entries, level, source, search],
  );

  useEffect(() => {
    if (!following || !boxRef.current) return;
    boxRef.current.scrollTop = boxRef.current.scrollHeight;
  }, [filtered, following]);

  const clear = async () => {
    try {
      await api.post('logs/clear', {});
      setEntries([]);
      sinceRef.current = 0;
      toast(t('logs.cleared'), 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), 'error');
    }
  };

  const copyAll = async () => {
    try {
      await navigator.clipboard.writeText(filtered.map((entry) => `${new Date(entry.time).toISOString()} [${entry.level}] [${entry.source}] ${entry.message}`).join('\n'));
      toast(t('logs.copied'), 'success');
    } catch {
      toast(t('errors.networkFailed'), 'error');
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented<'all' | 'info' | 'warning' | 'error' | 'debug'>
          value={level}
          onChange={setLevel}
          options={[
            { value: 'all', label: t('logs.all') },
            { value: 'info', label: 'INFO' },
            { value: 'warning', label: 'WARN' },
            { value: 'error', label: 'ERROR' },
            { value: 'debug', label: 'DEBUG' },
          ]}
          size="sm"
        />
        <select
          value={source}
          onChange={(event) => setSource(event.target.value)}
          className="focus-ring h-8 rounded-lg border border-line/12 bg-surface2/60 px-2 text-[12px] text-ink"
        >
          <option value="all">{t('logs.filterSource')}：{t('logs.all')}</option>
          {sources.map((item) => (
            <option key={item} value={item}>{item}</option>
          ))}
        </select>
        <SearchInput value={search} onChange={setSearch} className="min-w-[160px] flex-1 sm:max-w-[260px]" />
        <div className="ml-auto flex items-center gap-1">
          <Button variant="ghost" size="sm" icon={paused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />} onClick={() => setPaused((value) => !value)}>
            {paused ? t('logs.resume') : t('logs.pause')}
          </Button>
          <Button variant="ghost" size="sm" icon={<RefreshCw className="h-3.5 w-3.5" />} onClick={() => { void load(true); }}>{t('common.refresh')}</Button>
          <Button variant="ghost" size="sm" icon={<Copy className="h-3.5 w-3.5" />} onClick={() => { void copyAll(); }}>{t('logs.copyAll')}</Button>
          <Button variant="ghost" size="sm" className="text-danger/80 hover:text-danger" icon={<Trash2 className="h-3.5 w-3.5" />} onClick={() => { void clear(); }}>{t('logs.clear')}</Button>
        </div>
      </div>

      <Card padded={false} className="overflow-hidden">
        {filtered.length === 0 ? (
          <EmptyState icon={<ScrollText className="h-5 w-5" />} title={t('logs.empty')} />
        ) : (
          <div
            ref={boxRef}
            onScroll={() => {
              const box = boxRef.current;
              if (box) setFollowing(box.scrollHeight - box.scrollTop - box.clientHeight < 40);
            }}
            className="scrollbar-thin max-h-[calc(100vh-220px)] min-h-[320px] overflow-auto px-3 py-2"
          >
            {filtered.map((entry) => (
              <div key={entry.id} className="log-line border-b border-line/5 py-1 text-[11px] last:border-0">
                <span className="mono text-muted/70">{new Date(entry.time).toLocaleTimeString(locale === 'zh' ? 'zh-CN' : 'en-US', { hour12: false })}</span>
                <span className="log-source mono text-muted/60">{entry.source}</span>
                <span>
                  <Badge tone={LEVEL_TONE[entry.level] || 'neutral'} className="!px-1 !text-[10px]">{entry.level.toUpperCase()}</Badge>
                </span>
                <span className="min-w-0 break-all whitespace-pre-wrap text-ink/85">{entry.message}</span>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
