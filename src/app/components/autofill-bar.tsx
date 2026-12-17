// compact autofill bar rendered beneath answers whenever fields on the page can
// be filled or recently filled fields can be undone.

import { Button, Kbd, Note, Spinner } from '~/app/components/bits';
import type { AutofillController } from '~/app/state/autofill';
import { describeAction } from '~/shared/autofill';
import { t, type UiLanguage } from '~/shared/i18n';
import { DEFAULT_SHORTCUTS, formatShortcutDisplay } from '~/shared/shortcuts';

export function AutofillBar({
  autofill,
  tabToAccept,
  overlayOpacity,
  acceptShortcut = DEFAULT_SHORTCUTS.acceptSuggestion,
  uiLanguage = 'en',
}: {
  autofill: AutofillController;
  tabToAccept: boolean;
  overlayOpacity: number;
  acceptShortcut?: string;
  uiLanguage?: UiLanguage;
}): JSX.Element | null {
  const count = autofill.plan?.actions.length ?? 0;
  if (!count && !autofill.status && !autofill.canUndo) return null;

  const opacityPct = Math.round(overlayOpacity * 100);
  const acceptLabel = formatShortcutDisplay(acceptShortcut);

  return (
    <div
      data-autofill-bar
      className="flex shrink-0 flex-col gap-1.5 rounded-md border border-border bg-elevated p-2"
    >
      {count > 0 && autofill.plan ? (
        <>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              tone="accent"
              size="sm"
              data-action="apply-autofill"
              onClick={() => void autofill.apply()}
              disabled={autofill.busy}
              title={t(uiLanguage, 'bar.applyTitle')}
            >
              {autofill.busy ? <Spinner /> : null}
              <span>{t(uiLanguage, 'bar.apply', { count })}</span>
            </Button>

            <Button
              tone="plain"
              size="sm"
              data-action="toggle-borders"
              onClick={autofill.toggleBordersTransparent}
              title={
                autofill.bordersTransparent
                  ? t(uiLanguage, 'bar.showBordersTitle')
                  : t(uiLanguage, 'bar.hideBordersTitle')
              }
            >
              {autofill.bordersTransparent
                ? t(uiLanguage, 'bar.bordersTransparent')
                : t(uiLanguage, 'bar.bordersPct', { pct: opacityPct })}
            </Button>

            <Button
              tone="quiet"
              size="sm"
              data-action="dismiss-autofill"
              onClick={autofill.dismiss}
              disabled={autofill.busy}
            >
              {t(uiLanguage, 'bar.dismiss')}
            </Button>

            {tabToAccept && acceptLabel !== 'not set' ? (
              <span className="ml-auto inline-flex items-center gap-1 text-2xs text-subtle">
                <Kbd>{acceptLabel}</Kbd>
                <span>{t(uiLanguage, 'bar.toFill')}</span>
              </span>
            ) : null}
          </div>

          <ul className="m-0 flex flex-wrap gap-1 list-none p-0">
            {autofill.plan.actions.slice(0, 4).map((action, idx) => (
              <li
                key={action.index}
                className="max-w-full truncate rounded-sm border border-border bg-canvas px-1.5 py-0.5 font-mono text-2xs text-muted"
              >
                {`${idx + 1}. ${describeAction(action)}`}
              </li>
            ))}
            {count > 4 ? (
              <li className="rounded-sm border border-border bg-canvas px-1.5 py-0.5 font-mono text-2xs text-subtle">
                {t(uiLanguage, 'bar.more', { count: count - 4 })}
              </li>
            ) : null}
          </ul>
        </>
      ) : null}

      {autofill.status || autofill.canUndo ? (
        <div className="flex items-center gap-2">
          {autofill.status ? (
            <Note tone={autofill.statusTone} className="flex-1 py-1 text-2xs">
              {autofill.status}
            </Note>
          ) : null}
          {autofill.canUndo ? (
            <Button
              tone="plain"
              size="sm"
              data-action="undo-autofill"
              onClick={() => void autofill.undo()}
              disabled={autofill.busy}
            >
              {t(uiLanguage, 'bar.undo')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
