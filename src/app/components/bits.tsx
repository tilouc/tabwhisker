// the small shared pieces of the interface.

import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { formatUsage } from '~/shared/pricing';
import type { Price } from '~/shared/pricing';
import type { Usage } from '~/shared/types';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: 'accent' | 'plain' | 'quiet';
};

export function Button({ tone = 'plain', className = '', ...rest }: ButtonProps): JSX.Element {
  const look =
    tone === 'accent' ? 'tw-btn tw-btn-accent' : tone === 'quiet' ? 'tw-btn tw-btn-quiet' : 'tw-btn';
  return <button type="button" className={`${look} ${className}`.trim()} {...rest} />;
}

export function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}): JSX.Element {
  return (
    <label className="block space-y-1">
      <span className="tw-label">{label}</span>
      {children}
      {hint ? <span className="tw-hint">{hint}</span> : null}
    </label>
  );
}

export function Note({
  tone = 'info',
  children,
}: {
  tone?: 'info' | 'bad' | 'good';
  children: ReactNode;
}): JSX.Element {
  const look = tone === 'bad' ? 'tw-note tw-note-bad' : tone === 'good' ? 'tw-note tw-note-good' : 'tw-note';
  return <div className={look}>{children}</div>;
}

export function Spinner(): JSX.Element {
  return <span className="tw-spinner" aria-hidden="true" />;
}

export function Empty({ children }: { children: ReactNode }): JSX.Element {
  return <div className="tw-empty">{children}</div>;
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
    <div className="tw-usage">
      <span>{formatUsage(usage, price)}</span>
      <span className="tw-usage-model" title={model}>
        {model}
      </span>
      {price ? null : <span title="no price on file for this model id">cost unknown</span>}
    </div>
  );
}
