// settings section 1: the cat (fill toggle, proactive toggle, quick shortcuts).

import { t, type UiLanguage } from '~/shared/i18n';
import type { Settings } from '~/shared/settings';
import { formatShortcutDisplay } from '~/shared/shortcuts';

export function CatSettingsSection({
  settings,
  lang,
  update,
}: {
  settings: Settings;
  lang: UiLanguage;
  update: (patch: Partial<Settings>) => void;
}): JSX.Element {
  const fillOn = settings.autofillMode !== 'off';
  const catActionLabel = formatShortcutDisplay(settings.shortcuts.catAction);
  const editLabel = formatShortcutDisplay(settings.shortcuts.editSuggestion);

  return (
    <section className="set" data-settings-section="cat">
      <h3>{t(lang, 'settings.secCat')}</h3>

      <div className="opt">
        <div>
          <b>{t(lang, 'settings.fillMyForms')}</b>
          <span className="opt-hint">{t(lang, 'settings.fillMyFormsHint')}</span>
        </div>
        <input
          type="checkbox"
          className="sw"
          data-autofill-mode={fillOn ? 'on' : 'off'}
          checked={fillOn}
          onChange={(event) => update({ autofillMode: event.target.checked ? 'suggest' : 'off' })}
          aria-label={t(lang, 'settings.fillMyForms')}
        />
      </div>

      <div className="opt">
        <div>
          <b>{t(lang, 'settings.catProactive')}</b>
          <span className="opt-hint">
            {t(lang, 'settings.catProactiveShortHint', { shortcut: catActionLabel })}
          </span>
        </div>
        <input
          type="checkbox"
          className="sw"
          data-cat-proactive={settings.catProactive ? 'on' : 'off'}
          checked={settings.catProactive}
          onChange={(event) => update({ catProactive: event.target.checked })}
          aria-label={t(lang, 'settings.catProactive')}
        />
      </div>

      <div className="opt">
        <div>
          <b>{t(lang, 'shortcut.catAction.label')}</b>
        </div>
        <kbd>{catActionLabel}</kbd>
      </div>

      <div className="opt">
        <div>
          <b>{t(lang, 'shortcut.editSuggestion.label')}</b>
        </div>
        <kbd>{editLabel}</kbd>
      </div>
    </section>
  );
}
