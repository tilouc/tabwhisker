// settings section 3: look (theme color, dark/light, interface language, reply language).

import { useId } from 'react';
import { REPLY_LANGUAGES } from '~/llm/prompts';
import { ACCENT_PRESETS, normalizeHex } from '~/shared/accent';
import { t, UI_LANGUAGES, type UiLanguage } from '~/shared/i18n';
import type { Settings, ThemeMode } from '~/shared/settings';

export function LookSettingsSection({
  settings,
  lang,
  update,
  setTheme,
}: {
  settings: Settings;
  lang: UiLanguage;
  update: (patch: Partial<Settings>) => void;
  setTheme: (theme: ThemeMode) => void;
}): JSX.Element {
  const themeId = useId();
  const uiLangId = useId();
  const replyLangId = useId();

  return (
    <section className="set" data-settings-section="look">
      <h3>{t(lang, 'settings.secLook')}</h3>

      <div className="opt">
        <div>
          <b>{t(lang, 'settings.accentColor')}</b>
        </div>
        <div className="dots" role="group" aria-label={t(lang, 'settings.accentColor')}>
          {ACCENT_PRESETS.map((preset) => {
            const active = normalizeHex(settings.accent) === preset.hex;
            return (
              <button
                key={preset.hex}
                type="button"
                className="dot"
                data-swatch={preset.name}
                aria-pressed={active}
                style={{ background: preset.hex }}
                onClick={() => update({ accent: preset.hex })}
                aria-label={preset.name}
                title={preset.name}
              />
            );
          })}
        </div>
      </div>

      <div className="opt">
        <div>
          <label htmlFor={themeId} className="opt-title">
            {t(lang, 'settings.themeLabel')}
          </label>
        </div>
        <select
          id={themeId}
          data-theme-select
          className="pick"
          value={settings.theme}
          onChange={(event) => setTheme(event.target.value as ThemeMode)}
        >
          <option value="dark">{t(lang, 'settings.themeDark')}</option>
          <option value="light">{t(lang, 'settings.themeLight')}</option>
        </select>
      </div>

      <div className="opt">
        <div>
          <label htmlFor={uiLangId} className="opt-title">
            {t(lang, 'settings.languageLabel')}
          </label>
        </div>
        <select
          id={uiLangId}
          data-ui-language-select
          className="pick"
          value={lang}
          onChange={(event) => update({ uiLanguage: event.target.value as UiLanguage })}
        >
          {UI_LANGUAGES.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.label}
            </option>
          ))}
        </select>
      </div>

      <div className="opt">
        <div>
          <label htmlFor={replyLangId} className="opt-title">
            {t(lang, 'settings.replyLanguage')}
          </label>
          <span className="opt-hint">{t(lang, 'settings.replyLanguageHint')}</span>
        </div>
        <select
          id={replyLangId}
          data-reply-language-select
          className="pick"
          value={settings.replyLanguage}
          onChange={(event) => update({ replyLanguage: event.target.value })}
        >
          {REPLY_LANGUAGES.map((language) => (
            <option key={language} value={language}>
              {language}
            </option>
          ))}
        </select>
      </div>
    </section>
  );
}
