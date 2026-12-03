// small, modular ui primitives built strictly on css-variable tailwind tokens.

import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { formatUsage } from '~/shared/pricing';
import type { Price } from '~/shared/pricing';
import type { Usage } from '~/shared/types';

export const INPUT_CLASSES =
  'w-full rounded-lg border border-border bg-canvas px-2.5 py-1.5 text-[12px] text-foreground placeholder:text-subtle transition-colors duration-150 focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent-soft disabled:cursor-not-allowed disabled:opacity-50';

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
    'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border text-[12px] leading-none cursor-pointer select-none transition-all duration-150 ease-out active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-soft focus-visible:border-accent disabled:pointer-events-none disabled:opacity-45';
  const padding = size === 'sm' ? 'px-2 py-1 text-[11px]' : 'px-2.5 py-1.5';
  const look =
    tone === 'accent'
      ? 'border-accent bg-accent font-semibold text-accent-foreground hover:border-accent-hover hover:bg-accent-hover'
      : tone === 'quiet'
        ? 'border-border/80 bg-transparent text-muted hover:border-border-strong hover:bg-elevated hover:text-foreground'
        : 'border-border bg-elevated text-foreground hover:border-border-strong hover:bg-elevated-hover';

  return <button type="button" className={`${base} ${padding} ${look} ${className}`.trim()} {...rest} />;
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
      <label htmlFor={htmlFor} className="block text-[11px] font-medium tracking-wide text-muted">
        {label}
      </label>
      {children}
      {hint ? <p className="m-0 text-[11px] leading-snug text-subtle">{hint}</p> : null}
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
      <legend className="block p-0 text-[11px] font-medium tracking-wide text-muted">{label}</legend>
      {children}
      {hint ? <p className="m-0 text-[11px] leading-snug text-subtle">{hint}</p> : null}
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
        : 'border-border border-l-accent bg-elevated text-foreground';

  return (
    <div
      role={tone === 'bad' ? 'alert' : 'status'}
      aria-live={tone === 'bad' ? 'assertive' : 'polite'}
      data-tone={tone}
      className={`shrink-0 rounded-lg border border-l-2 px-2.5 py-1.5 text-[12px] leading-snug ${look} ${className}`.trim()}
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
    <kbd className="inline-flex items-center rounded border border-border bg-elevated px-1.5 py-0.5 font-mono text-[10.5px] leading-none text-muted">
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
    <div className="flex h-full min-h-[140px] flex-col items-center justify-center gap-3 px-4 py-6 text-center">
      {showMark ? (
        <div
          className="flex h-11 w-[84px] items-center justify-center rounded-xl bg-white px-2.5 py-1.5 ring-1 ring-border shadow-xs transition-transform duration-200 ease-out hover:scale-[1.03]"
          aria-hidden="true"
        >
          <img src="icons/logo-mark.png" alt="" className="block h-full w-full object-contain" />
        </div>
      ) : null}
      <p className="m-0 max-w-[260px] text-[12px] leading-relaxed text-muted">{children}</p>
      {hint ? <div className="flex flex-wrap items-center justify-center gap-1.5 text-[11px] text-subtle">{hint}</div> : null}
    </div>
  );
}

/** skeleton placeholder while awaiting the first streamed token or settings hydration. */
export function AnswerSkeleton({ label }: { label: string }): JSX.Element {
  return (
    <div className="space-y-3 py-2" role="status" aria-live="polite">
      <div className="flex items-center gap-2 text-[12px] text-muted">
        <Spinner />
        <span>{label}</span>
      </div>
      <div className="space-y-2 animate-pulse motion-reduce:animate-none" aria-hidden="true">
        <div className="h-3 w-4/5 rounded bg-elevated" />
        <div className="h-3 w-full rounded bg-elevated" />
        <div className="h-3 w-2/3 rounded bg-elevated" />
      </div>
    </div>
  );
}

/** collapsible reasoning trace shared by solve and chat tabs. */
export function ThinkingDisclosure({
  reasoning,
  streaming = false,
}: {
  reasoning: string;
  streaming?: boolean;
}): JSX.Element {
  return (
    <details
      className="group mb-2 rounded-lg border border-border/70 bg-elevated/50 px-2.5 py-1.5 text-[11.5px] text-muted transition-colors duration-150"
      open={streaming}
    >
      <summary className="flex cursor-pointer list-none items-center gap-1.5 select-none text-[11px] font-medium text-muted hover:text-foreground focus-visible:outline-none">
        <span
          className="inline-block text-[9px] text-subtle transition-transform duration-150 group-open:rotate-90"
          aria-hidden="true"
        >
          ▶
        </span>
        <span>{streaming ? 'thinking…' : 'thinking'}</span>
      </summary>
      <p className="mt-1.5 mb-0 max-h-40 overflow-y-auto whitespace-pre-wrap border-l-2 border-border pl-2 text-[11.5px] leading-relaxed text-subtle">
        {reasoning}
      </p>
    </details>
  );
}

/**
 * the usage readout. a model we have no price for shows token counts only,
 * which is the honest option: a made-up cost is worse than none.
 */
export function UsageLine({
  usage,
  price,
  model,
}: {
  usage: Usage | null;
  price: Price | null;
  model: string;
}): JSX.Element | null {
  if (!usage) return null;
  return (
    <div className="flex shrink-0 items-baseline gap-2 border-t border-border/60 pt-1.5 text-[11px] tabular-nums text-subtle">
      <span>{formatUsage(usage, price)}</span>
      <span className="ml-auto max-w-[48%] truncate font-mono text-[10.5px] text-muted" title={model}>
        {model}
      </span>
      {price ? null : (
        <span className="shrink-0" title="no price on file for this model id">
          cost unknown
        </span>
      )}
    </div>
  );
}
