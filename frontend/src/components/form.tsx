import type { ReactNode } from 'react';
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
          className={`focus-ring h-9 w-full rounded-lg border border-line/12 bg-surface2/60 px-2.5 text-[12px] text-ink placeholder:text-muted/50 disabled:opacity-60 ${mono ? 'mono' : ''}`}
        />
      )}
      {hint ? <span className="mt-1 block text-[10px] leading-relaxed text-muted/70">{hint}</span> : null}
    </label>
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
