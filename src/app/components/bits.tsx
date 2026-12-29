// minimal window primitives styled by index.css (no cards, no spinner loop).

import { IconChevronRight } from '~/app/components/icons';
import { t, type UiLanguage } from '~/shared/i18n';
import { formatUsage, type Price } from '~/shared/pricing';
import type { Usage } from '~/shared/types';

/** one-line disclosure for optional model reasoning. */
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
    <details className="thinking-disclosure" open={streaming}>
      <summary>
        <IconChevronRight size={14} />
        <span>{t(uiLanguage, streaming ? 'bits.thinkingLive' : 'bits.thinking')}</span>
      </summary>
      <p className="thinking-body">{reasoning}</p>
    </details>
  );
}

/** quiet usage readout beneath the composer when a reply reported tokens. */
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
    <div className="usage-line">
      <span>{formatUsage(usage, price)}</span>
      <span className="usage-model" title={model}>
        {model}
      </span>
    </div>
  );
}
