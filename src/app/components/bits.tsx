// minimal window primitives styled by index.css (no cards, no spinner loop).

import { IconChevronRight } from '~/app/components/icons';
import { t, type UiLanguage } from '~/shared/i18n';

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
