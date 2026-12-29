// flat autofill summary line: one sentence and its keys, never a colored card.

import type { AutofillController } from '~/app/state/autofill';
import { describeAction } from '~/shared/autofill';
import { t, type UiLanguage } from '~/shared/i18n';
import { DEFAULT_SHORTCUTS, formatShortcutDisplay } from '~/shared/shortcuts';

export function AutofillBar({
  autofill,
  acceptShortcut = DEFAULT_SHORTCUTS.acceptSuggestion,
  uiLanguage = 'en',
  aiReady = false,
  onFillRestWithAi,
  onOpenMemory,
  onAddKey,
}: {
  autofill: AutofillController;
  acceptShortcut?: string;
  uiLanguage?: UiLanguage;
  aiReady?: boolean;
  onFillRestWithAi?: () => void;
  onOpenMemory?: () => void;
  onAddKey?: () => void;
}): JSX.Element | null {
  const count = autofill.plan?.actions.length ?? 0;
  const hasUnknown = autofill.unknownCount > 0;
  if (!count && !autofill.status && !autofill.canUndo && !hasUnknown) return null;

  const acceptLabel = formatShortcutDisplay(acceptShortcut);
  const showNothingFoundActions =
    count === 0 && autofill.status === t(uiLanguage, 'memory.nothingFound');
  const showFillRest = hasUnknown && aiReady && Boolean(onFillRestWithAi);
  const toneClass =
    autofill.statusTone === 'bad' ? 'bad' : autofill.statusTone === 'good' ? 'ok' : 'info';

  return (
    <div data-autofill-bar className="fill-summary">
      {autofill.status || autofill.canUndo || showFillRest ? (
        <div className="fill-summary-row">
          {autofill.status ? (
            <span
              data-autofill-status
              role={autofill.statusTone === 'bad' ? 'alert' : 'status'}
              aria-live={autofill.statusTone === 'bad' ? 'assertive' : 'polite'}
              data-tone={autofill.statusTone}
              className={`fill-summary-text ${toneClass}`}
            >
              {autofill.status}
            </span>
          ) : null}
          {autofill.canUndo ? (
            <button
              type="button"
              className="key sm"
              data-action="undo-autofill"
              onClick={() => void autofill.undo()}
              disabled={autofill.busy}
            >
              {t(uiLanguage, 'bar.undo')}
            </button>
          ) : null}
          {showFillRest ? (
            <button
              type="button"
              className="key sm"
              data-action="fill-rest-with-ai"
              onClick={onFillRestWithAi}
              disabled={autofill.busy}
            >
              {t(uiLanguage, 'memory.fillRestWithAi')}
            </button>
          ) : null}
          {showNothingFoundActions && onOpenMemory ? (
            <button
              type="button"
              className="say"
              data-action="open-memory"
              onClick={onOpenMemory}
            >
              {t(uiLanguage, 'memory.editLink')}
            </button>
          ) : null}
          {showNothingFoundActions && !aiReady && onAddKey ? (
            <button
              type="button"
              className="say"
              data-action="add-key"
              onClick={onAddKey}
            >
              {t(uiLanguage, 'memory.addKeyOptional')}
            </button>
          ) : null}
        </div>
      ) : null}

      {count > 0 && autofill.plan ? (
        <>
          <div className="fill-summary-row">
            <button
              type="button"
              className="key main sm"
              data-action="apply-autofill"
              onClick={() => void autofill.apply()}
              disabled={autofill.busy}
              title={t(uiLanguage, 'bar.applyTitle')}
            >
              <span>{t(uiLanguage, 'bar.apply', { count })}</span>
              {acceptLabel !== 'not set' ? <small>{acceptLabel}</small> : null}
            </button>
            <button
              type="button"
              className="say"
              data-action="dismiss-autofill"
              onClick={autofill.dismiss}
              disabled={autofill.busy}
            >
              {t(uiLanguage, 'bar.dismiss')}
            </button>
          </div>
          <ul className="fill-fields">
            {autofill.plan.actions.slice(0, 4).map((action, idx) => (
              <li key={action.index}>{`${idx + 1}. ${describeAction(action)}`}</li>
            ))}
            {count > 4 ? <li>{t(uiLanguage, 'bar.more', { count: count - 4 })}</li> : null}
          </ul>
        </>
      ) : null}
    </div>
  );
}
