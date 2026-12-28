import { useCallback, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Button, Note } from '~/app/components/bits';
import { IconChevronRight, IconClose } from '~/app/components/icons';
import { t, type I18nKey, type UiLanguage } from '~/shared/i18n';
import type { RuntimeMessage } from '~/shared/protocol';
import type { Settings } from '~/shared/settings';
import {
  DEFAULT_SHORTCUTS,
  formatShortcutDisplay,
  SHORTCUT_META,
  shortcutFromKeyEvent,
  type ShortcutId,
  type ShortcutMeta,
} from '~/shared/shortcuts';

export function ShortcutsSettingsSection({
  settings,
  lang,
  update,
}: {
  settings: Settings;
  lang: UiLanguage;
  update: (patch: Partial<Settings>) => void;
}): JSX.Element {
  const [recordingId, setRecordingId] = useState<ShortcutId | null>(null);
  const [shortcutNotice, setShortcutNotice] = useState<string | null>(null);

  const handleShortcutKeyDown = useCallback(
    (meta: ShortcutMeta, event: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (recordingId !== meta.id) return;
      event.preventDefault();
      event.stopPropagation();

      if (
        event.key === 'Escape' &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        !event.metaKey &&
        meta.id !== 'dismissSuggestion'
      ) {
        setRecordingId(null);
        setShortcutNotice(null);
        return;
      }

      if (
        (event.key === 'Backspace' || event.key === 'Delete') &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        !event.metaKey
      ) {
        update({ shortcuts: { ...settings.shortcuts, [meta.id]: '' } });
        setRecordingId(null);
        const label = t(lang, `shortcut.${meta.id}.label` as I18nKey);
        setShortcutNotice(t(lang, 'settings.shortcutUnbound', { label }));
        return;
      }

      const combo = shortcutFromKeyEvent(event);
      if (!combo) return;

      if (!meta.allowBareKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
        setShortcutNotice(t(lang, 'settings.shortcutModifierNeeded'));
        return;
      }

      update({ shortcuts: { ...settings.shortcuts, [meta.id]: combo } });
      setRecordingId(null);
      setShortcutNotice(null);
    },
    [lang, recordingId, settings.shortcuts, update],
  );

  const openChromeShortcuts = useCallback(() => {
    chrome.runtime
      .sendMessage({ type: 'open-chrome-shortcuts' } satisfies RuntimeMessage)
      .catch(() => {});
  }, []);

  return (
    <details
      data-shortcuts-section
      data-settings-section="shortcuts"
      className="group overflow-hidden rounded-md border border-border bg-elevated"
    >
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2.5 select-none text-xs font-medium text-foreground transition-colors duration-[120ms] hover:bg-elevated-hover focus-visible:outline-none">
        <span className="inline-flex text-subtle transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none">
          <IconChevronRight size={14} />
        </span>
        <span>{t(lang, 'settings.commands')}</span>
        <span className="ml-auto font-mono text-2xs tabular-nums text-subtle">
          {SHORTCUT_META.length}
        </span>
      </summary>

      <div className="flex flex-col gap-2 border-t border-border px-3 py-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="m-0 min-w-0 flex-1 text-2xs leading-snug text-subtle">
            {t(lang, 'settings.commandsHint')}
          </p>
          <div className="flex max-w-full flex-wrap items-center gap-1">
            <Button
              tone="quiet"
              size="sm"
              data-action="reset-shortcuts"
              onClick={() => {
                setRecordingId(null);
                setShortcutNotice(null);
                update({ shortcuts: { ...DEFAULT_SHORTCUTS } });
              }}
            >
              {t(lang, 'settings.reset')}
            </Button>
            <Button
              tone="quiet"
              size="sm"
              data-action="chrome-shortcuts"
              onClick={openChromeShortcuts}
              title={t(lang, 'settings.openChromeShortcutsTitle')}
            >
              {t(lang, 'settings.chromeShortcuts')}
            </Button>
          </div>
        </div>

        <div className="divide-y divide-border overflow-hidden rounded-md border border-border bg-surface">
          {SHORTCUT_META.map((meta) => {
            const isRecording = recordingId === meta.id;
            const currentValue = settings.shortcuts[meta.id];
            const shortcutLabel = t(lang, `shortcut.${meta.id}.label` as I18nKey);
            const shortcutHint = t(lang, `shortcut.${meta.id}.hint` as I18nKey);
            return (
              <div
                key={meta.id}
                title={shortcutHint}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 transition-colors duration-[120ms] hover:bg-elevated-hover"
              >
                <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
                  {shortcutLabel}
                </span>
                <div className="flex max-w-full flex-wrap items-center gap-1">
                  <button
                    type="button"
                    data-shortcut={meta.id}
                    aria-pressed={isRecording}
                    onClick={() => {
                      setShortcutNotice(null);
                      setRecordingId(isRecording ? null : meta.id);
                    }}
                    onBlur={() => {
                      if (isRecording) setRecordingId(null);
                    }}
                    onKeyDown={(event) => handleShortcutKeyDown(meta, event)}
                    className={`min-w-[84px] cursor-pointer rounded-sm border px-2 py-0.5 text-center font-mono text-2xs transition-colors duration-[120ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
                      isRecording
                        ? 'border-accent bg-elevated font-medium text-foreground'
                        : currentValue
                          ? 'border-border-strong bg-elevated text-foreground hover:border-muted'
                          : 'border-border bg-elevated text-subtle hover:border-border-strong'
                    }`}
                  >
                    {isRecording
                      ? t(lang, 'settings.pressKeys')
                      : formatShortcutDisplay(currentValue)}
                  </button>
                  {currentValue ? (
                    <button
                      type="button"
                      aria-label={t(lang, 'settings.clearShortcutAria', { label: shortcutLabel })}
                      title={t(lang, 'settings.clearShortcut')}
                      onClick={() => {
                        setRecordingId(null);
                        setShortcutNotice(null);
                        update({ shortcuts: { ...settings.shortcuts, [meta.id]: '' } });
                      }}
                      className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent text-subtle hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    >
                      <IconClose size={14} className="h-3.5 w-3.5" />
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>

        {shortcutNotice ? <Note tone="info">{shortcutNotice}</Note> : null}
      </div>
    </details>
  );
}
