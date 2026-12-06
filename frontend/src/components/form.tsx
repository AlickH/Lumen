import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Switch } from './ui';

export function TextInput({
  label,
  value,
  onChange,
  placeholder,
  hint,
  type = 'text',
  mono,
  textarea,
  rows = 3,
  disabled,
  onFocus,
  onBlur,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  hint?: ReactNode;
  type?: string;
  mono?: boolean;
  textarea?: boolean;
  rows?: number;
  disabled?: boolean;
  onFocus?: () => void;
  onBlur?: () => void;
}) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-[11px] text-muted">{label}</span>
      {textarea ? (
        <textarea
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          rows={rows}
          disabled={disabled}
          onFocus={onFocus}
          onBlur={onBlur}
          spellCheck={false}
          className={`focus-ring w-full resize-y rounded-lg border border-line/12 bg-surface2/60 px-2.5 py-1.5 text-[12px] text-ink placeholder:text-muted/50 disabled:opacity-60 ${mono ? 'mono' : ''}`}
        />
      ) : (
        <input
          value={value}
          type={type}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          disabled={disabled}
          onFocus={onFocus}
          onBlur={onBlur}
          className={`focus-ring h-9 w-full rounded-lg border border-line/12 bg-surface2/60 px-2.5 text-[12px] text-ink placeholder:text-muted/50 disabled:opacity-60 ${mono ? 'mono' : ''}`}
        />
      )}
      {hint ? <span className="mt-1 block text-[10px] leading-relaxed text-muted/70">{hint}</span> : null}
    </label>
  );
}

// 数字字段在编辑期间保留用户输入的文本，失焦时再按范围收敛，
// 避免清空重输时被默认值当场改写。
export function NumberInput({
  label,
  value,
  onChange,
  min,
  max,
  hint,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  hint?: ReactNode;
}) {
  const [text, setText] = useState(() => String(value));
  const editing = useRef(false);

  useEffect(() => {
    if (!editing.current) setText(String(value));
  }, [value]);

  const clamp = (number: number) => Math.min(max ?? Number.MAX_SAFE_INTEGER, Math.max(min ?? Number.MIN_SAFE_INTEGER, number));

  return (
    <TextInput
      label={label}
      type="number"
      value={text}
      hint={hint}
      onFocus={() => {
        editing.current = true;
      }}
      onChange={(raw) => {
        setText(raw);
        const number = Number(raw);
        if (raw.trim() !== '' && Number.isFinite(number)) onChange(clamp(number));
      }}
      onBlur={() => {
        editing.current = false;
        const number = Number(text);
        const next = text.trim() !== '' && Number.isFinite(number) ? clamp(number) : value;
        setText(String(next));
        onChange(next);
      }}
    />
  );
}

// 列表字段在编辑期间保留原始文本，否则「逗号/换行刚输入就被过滤掉」会让第二项永远录不进去。
export function ListInput<T>({
  label,
  value,
  parse,
  format,
  onChange,
  placeholder,
  hint,
  textarea,
  rows,
  mono,
}: {
  label: string;
  value: T[];
  parse: (text: string) => T[];
  format: (value: T[]) => string;
  onChange: (value: T[]) => void;
  placeholder?: string;
  hint?: ReactNode;
  textarea?: boolean;
  rows?: number;
  mono?: boolean;
}) {
  const formatRef = useRef(format);
  formatRef.current = format;
  const [text, setText] = useState(() => format(value));
  const editing = useRef(false);

  useEffect(() => {
    if (!editing.current) setText(formatRef.current(value));
  }, [value]);

  return (
    <TextInput
      label={label}
      value={text}
      onChange={(raw) => {
        setText(raw);
        onChange(parse(raw));
      }}
      onFocus={() => {
        editing.current = true;
      }}
      onBlur={() => {
        editing.current = false;
        const parsed = parse(text);
        setText(format(parsed));
        onChange(parsed);
      }}
      placeholder={placeholder}
      hint={hint}
      textarea={textarea}
      rows={rows}
      mono={mono}
    />
  );
}

export function SelectInput({
  label,
  value,
  options,
  onChange,
  hint,
  disabled,
}: {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  hint?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <label className="block min-w-0">
      <span className="mb-1 block text-[11px] text-muted">{label}</span>
      <select
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={disabled}
        className="focus-ring h-9 w-full rounded-lg border border-line/12 bg-surface2/60 px-2 text-[12px] text-ink disabled:opacity-60"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>{option.label}</option>
        ))}
      </select>
      {hint ? <span className="mt-1 block text-[10px] leading-relaxed text-muted/70">{hint}</span> : null}
    </label>
  );
}

export function ToggleRow({
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  hint?: ReactNode;
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-3 rounded-lg border border-line/8 bg-surface2/40 px-3 py-2">
      <div className="min-w-0">
        <p className="text-[12px] text-ink/90">{label}</p>
        {hint ? <p className="mt-0.5 text-[10px] leading-relaxed text-muted/75">{hint}</p> : null}
      </div>
      <Switch checked={checked} onChange={onChange} disabled={disabled} label={label} />
    </div>
  );
}

export function FormSection({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[11px] font-medium uppercase tracking-wide text-muted">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}
