export function splitComma(text: string): string[] {
  return text.split(',').map((item) => item.trim()).filter(Boolean);
}

export function joinComma(items: string[]): string {
  return items.join(', ');
}

export function splitLines(text: string): string[] {
  return text.split('\n').map((line) => line.trim()).filter(Boolean);
}

export function joinLines(items: string[]): string {
  return items.join('\n');
}

export function formatNumber(value: number, locale = 'zh'): string {
  return new Intl.NumberFormat(locale === 'zh' ? 'zh-CN' : 'en-US').format(value || 0);
}

export function formatDuration(input: number, t?: (key: string, vars?: Record<string, string | number>) => string): string {
  const seconds = Math.max(0, Math.floor(input));
  if (!t) {
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24) return `${hours}h ${minutes % 60}m`;
    return `${Math.floor(hours / 24)}d ${hours % 24}h`;
  }
  if (seconds < 60) return t('time.seconds', { count: seconds });
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return t('time.minutes', { count: minutes, seconds: seconds % 60 });
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return t('time.hours', { count: hours, minutes: minutes % 60 });
  return t('time.days', { count: Math.floor(hours / 24), hours: hours % 24 });
}

export function formatDateTime(timestamp: number | null | undefined, locale = 'zh'): string {
  if (!timestamp) return '—';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function formatDate(timestamp: number | null | undefined, locale = 'zh'): string {
  if (!timestamp) return '—';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat(locale === 'zh' ? 'zh-CN' : 'en-US', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

export function formatRelative(
  timestamp: number | null | undefined,
  t: (key: string, vars?: Record<string, string | number>) => string,
  now = Date.now(),
): string {
  if (!timestamp) return t('common.never');
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (seconds < 45) return t('time.justNow');
  if (seconds < 3600) return t('time.seconds', { count: Math.max(1, Math.round(seconds / 60)) * 60 });
  if (seconds < 86400) return formatDuration(seconds, t);
  return formatDateTime(timestamp);
}

export function initialOf(value: string): string {
  return (value || '?').trim().charAt(0).toUpperCase();
}

export function formatBytes(bytes: number, locale = 'zh'): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return locale === 'zh' ? '0 B' : '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const index = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  const value = bytes / 1024 ** index;
  return `${value >= 100 || index === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[index]}`;
}
