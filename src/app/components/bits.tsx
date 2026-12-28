// small, modular ui primitives built strictly on css-variable tailwind tokens.

import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { IconChevronRight } from '~/app/components/icons';
import { t, type UiLanguage } from '~/shared/i18n';
import { formatUsage } from '~/shared/pricing';
import type { Price } from '~/shared/pricing';
import type { Usage } from '~/shared/types';

export const INPUT_CLASSES =
  'h-8 w-full min-w-0 rounded-md border border-border bg-surface px-2.5 text-xs text-foreground placeholder:text-subtle transition-[border-color,box-shadow] duration-150 focus:border-border-strong focus:outline-none focus:ring-2 focus:ring-accent/30 disabled:cursor-not-allowed disabled:opacity-50';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: 'accent' | 'plain' | 'quiet';
  size?: 'sm' | 'md';
};

export function Button({
  tone = 'plain',
  size = 'md',
  className = '',
  ...rest
}: ButtonProps): JSX.Element {
  const base =
    'inline-flex items-center justify-center gap-1.5 whitespace-nowrap border text-xs leading-none cursor-pointer select-none transition-[color,background-color,border-color,transform] duration-100 ease-out active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:pointer-events-none disabled:opacity-45';
  const sizing =
    size === 'sm' ? 'h-7 rounded-sm px-2.5 text-2xs' : 'h-8 rounded-md px-3 text-xs';
  const look =
    tone === 'accent'
      ? 'border-accent bg-accent font-medium text-accent-foreground hover:border-accent-hover hover:bg-accent-hover'
      : tone === 'quiet'
        ? 'border-transparent bg-transparent font-medium text-muted hover:bg-elevated hover:text-foreground'
        : 'border-border bg-elevated font-medium text-foreground hover:border-border-strong hover:bg-elevated-hover';

  return <button type="button" className={`${base} ${sizing} ${look} ${className}`.trim()} {...rest} />;
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  dataAttr?: Record<string, string>;
}

/** sliding equal-width segmented control for 2-4 mutually exclusive choices. */
export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel?: string;
}): JSX.Element {
  const activeIndex = Math.max(
    0,
    options.findIndex((opt) => opt.value === value),
  );
  const count = Math.max(1, options.length);

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className="relative grid rounded-md border border-border bg-canvas p-0.5"
      style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
    >
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 rounded-sm border border-border-strong bg-elevated transition-transform duration-[180ms] [transition-timing-function:cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
        style={{
          width: `calc((100% - 4px) / ${count})`,
          transform: `translateX(${activeIndex * 100}%)`,
        }}
      />
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
            className={`relative z-10 flex h-7 cursor-pointer items-center justify-center whitespace-nowrap rounded-sm border-0 bg-transparent px-2.5 text-2xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface ${
              active ? 'text-foreground' : 'text-muted hover:text-foreground'
            }`}
            {...(opt.dataAttr ?? {})}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/** single-control form field wired via explicit htmlFor so labels stay valid html. */
export function Field({
  label,
  htmlFor,
  hint,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <div className="space-y-1.5">
      <label htmlFor={htmlFor} className="block text-xs font-medium text-muted">
        {label}
      </label>
      {children}
      {hint ? <p className="m-0 text-2xs leading-snug text-subtle">{hint}</p> : null}
    </div>
  );
}

/** accessible group container for segmented controls and color swatches. */
export function FieldGroup({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <fieldset className="m-0 min-w-0 space-y-1.5 border-0 p-0">
      <legend className="block p-0 text-xs font-medium text-muted">{label}</legend>
      {children}
      {hint ? <p className="m-0 text-2xs leading-snug text-subtle">{hint}</p> : null}
    </fieldset>
  );
}

export function Note({
  tone = 'info',
  children,
  className = '',
}: {
  tone?: 'info' | 'bad' | 'good';
  children: ReactNode;
  className?: string;
}): JSX.Element {
  const look =
    tone === 'bad'
      ? 'border-border border-l-destructive bg-destructive-soft text-destructive-foreground'
      : tone === 'good'
        ? 'border-border border-l-success bg-success-soft text-success-foreground'
        : 'border-border border-l-info bg-elevated text-foreground';

  return (
    <div
      role={tone === 'bad' ? 'alert' : 'status'}
      aria-live={tone === 'bad' ? 'assertive' : 'polite'}
      data-tone={tone}
      className={`shrink-0 rounded-md border border-l-2 px-2.5 py-1.5 text-xs leading-snug ${look} ${className}`.trim()}
    >
      {children}
    </div>
  );
}

export function Spinner({ className = '' }: { className?: string }): JSX.Element {
  return (
    <span
      className={`inline-block h-3 w-3 shrink-0 animate-spin rounded-full border-2 border-accent border-r-transparent motion-reduce:animate-[spin_2s_linear_infinite] ${className}`.trim()}
      aria-hidden="true"
    />
  );
}

export function Kbd({ children }: { children: ReactNode }): JSX.Element {
  return (
    <kbd className="inline-flex items-center rounded-sm border border-border bg-elevated px-1.5 py-0.5 font-mono text-2xs leading-none text-muted">
      {children}
    </kbd>
  );
}

export function Empty({
  children,
  hint,
  showMark = false,
}: {
  children: ReactNode;
  hint?: ReactNode;
  showMark?: boolean;
}): JSX.Element {
  return (
    <div className="flex h-full min-h-[148px] flex-col items-center justify-center gap-3 px-4 py-6 text-center">
      {showMark ? (
        <div
          className="flex h-10 w-20 items-center justify-center rounded-md border border-border bg-elevated px-2 py-1"
          aria-hidden="true"
        >
          <img src="icons/logo-mark.png" alt="" className="block h-full w-full object-contain" />
        </div>
      ) : null}
      <p className="tw-display m-0 max-w-[270px] text-md font-semibold text-foreground">
        {children}
      </p>
      {hint ? (
        <div className="flex flex-wrap items-center justify-center gap-x-2.5 gap-y-1.5 text-2xs text-subtle">
          {hint}
        </div>
      ) : null}
    </div>
  );
}

/** skeleton placeholder while awaiting the first streamed token or settings hydration. */
export function AnswerSkeleton({ label }: { label: string }): JSX.Element {
  return (
    <div className="space-y-3 py-2" role="status" aria-live="polite">
      <div className="flex items-center gap-2 text-xs text-muted">
        <Spinner />
        <span>{label}</span>
      </div>
      <div className="space-y-2" aria-hidden="true">
        <div className="tw-scanbar h-2.5 w-4/5 rounded-sm" />
        <div className="tw-scanbar h-2.5 w-full rounded-sm" />
        <div className="tw-scanbar h-2.5 w-2/3 rounded-sm" />
      </div>
    </div>
  );
}

/** one-line ghost disclosure for model reasoning. */
export function ThinkingDisclosure({
  reasoning,
  streaming = false,
  uiLanguage = 'en',
}: {
  reasoning: string;
  streaming?: boolean;
  uiLanguage?: UiLanguage;
}): JSX.Element {
  return (
    <details className="group mb-1.5 text-xs text-muted" open={streaming}>
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-sm py-0.5 select-none text-2xs font-medium text-muted transition-colors duration-150 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface">
        <span className="inline-flex text-subtle transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none">
          <IconChevronRight size={14} />
        </span>
        <span>{t(uiLanguage, streaming ? 'bits.thinkingLive' : 'bits.thinking')}</span>
      </summary>
      <p className="mt-1 mb-1 max-h-40 overflow-y-auto whitespace-pre-wrap border-l border-border-strong pl-2.5 text-xs leading-relaxed text-subtle">
        {reasoning}
      </p>
    </details>
  );
}

/** usage readout showing formatted tokens and active model. */
export function UsageLine({
  usage,
  price,
  model,
}: {
  usage: Usage | null;
  price: Price | null;
  model: string;
  uiLanguage?: UiLanguage;
}): JSX.Element | null {
  if (!usage) return null;
  return (
    <div className="flex shrink-0 items-baseline gap-2 border-t border-border pt-1.5 font-mono text-2xs tabular-nums text-subtle">
      <span>{formatUsage(usage, price)}</span>
      <span className="ml-auto max-w-[48%] truncate font-mono text-2xs text-muted" title={model}>
        {model}
      </span>
    </div>
  );
}
