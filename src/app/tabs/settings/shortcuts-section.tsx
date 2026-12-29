// settings section 4: all 8 editable keyboard shortcuts.

import { useCallback, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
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
    <section className="set" data-settings-section="shortcuts">
      <details className="fold" data-shortcuts-section>
        <summary>
          <span className="fold-chev">
            <IconChevronRight size={14} />
          </span>
          <h3>{t(lang, 'settings.secShortcuts')}</h3>
          <span className="fold-count">{SHORTCUT_META.length}</span>
        </summary>

        <div className="fold-body">
          <p className="soft" style={{ fontSize: '13.5px' }}>
            {t(lang, 'settings.commandsHint')}
          </p>
          <div className="set-actions" style={{ marginTop: 0 }}>
            <button
              type="button"
              className="say"
              data-action="reset-shortcuts"
              onClick={() => {
                setRecordingId(null);
                setShortcutNotice(null);
                update({ shortcuts: { ...DEFAULT_SHORTCUTS } });
              }}
            >
              {t(lang, 'settings.reset')}
            </button>
            <button
              type="button"
              className="say"
              data-action="chrome-shortcuts"
              onClick={openChromeShortcuts}
              title={t(lang, 'settings.openChromeShortcutsTitle')}
            >
              {t(lang, 'settings.chromeShortcuts')}
            </button>
          </div>

          <div>
            {SHORTCUT_META.map((meta) => {
              const isRecording = recordingId === meta.id;
              const currentValue = settings.shortcuts[meta.id];
              const shortcutLabel = t(lang, `shortcut.${meta.id}.label` as I18nKey);
              const shortcutHint = t(lang, `shortcut.${meta.id}.hint` as I18nKey);
              return (
                <div key={meta.id} title={shortcutHint} className="sc-row">
                  <span className="sc-label">{shortcutLabel}</span>
                  <div className="sc-controls">
                    <button
                      type="button"
                      data-shortcut={meta.id}
                      aria-pressed={isRecording}
                      className="kbd-btn"
                      onClick={() => {
                        setShortcutNotice(null);
                        setRecordingId(isRecording ? null : meta.id);
                      }}
                      onBlur={() => {
                        if (isRecording) setRecordingId(null);
                      }}
                      onKeyDown={(event) => handleShortcutKeyDown(meta, event)}
                    >
                      {isRecording
                        ? t(lang, 'settings.pressKeys')
                        : formatShortcutDisplay(currentValue)}
                    </button>
                    {currentValue ? (
                      <button
                        type="button"
                        className="ico"
                        aria-label={t(lang, 'settings.clearShortcutAria', { label: shortcutLabel })}
                        title={t(lang, 'settings.clearShortcut')}
                        onClick={() => {
                          setRecordingId(null);
                          setShortcutNotice(null);
                          update({ shortcuts: { ...settings.shortcuts, [meta.id]: '' } });
                        }}
                      >
                        <IconClose size={14} />
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>

          {shortcutNotice ? (
            <p className="status-line soft" role="status">
              {shortcutNotice}
            </p>
          ) : null}
        </div>
      </details>
    </section>
  );
}
