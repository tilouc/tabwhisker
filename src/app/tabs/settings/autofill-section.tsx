import { useCallback, useEffect, useId, useState } from 'react';
import { Button, INPUT_CLASSES, Note, SegmentedControl } from '~/app/components/bits';
import { t, type UiLanguage } from '~/shared/i18n';
import { MAX_PROFILE_CHARS, type Settings } from '~/shared/settings';
import { clearSiteCache, loadSiteCache } from '~/shared/site-cache';
import { SettingsRow, SettingsSection } from './layout';

export function AutofillSettingsSection({
  settings,
  lang,
  update,
}: {
  settings: Settings;
  lang: UiLanguage;
  update: (patch: Partial<Settings>) => void;
}): JSX.Element {
  const profileContentId = useId();
  const currentMode = settings.autofillMode === 'off' ? 'off' : 'on';

  const [cacheCount, setCacheCount] = useState(0);
  const [cacheClearedNotice, setCacheClearedNotice] = useState(false);

  useEffect(() => {
    let alive = true;
    void loadSiteCache()
      .then((cache) => {
        if (alive) setCacheCount(Object.keys(cache).length);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const handleClearCache = useCallback(() => {
    void clearSiteCache().then(() => {
      setCacheCount(0);
      setCacheClearedNotice(true);
      window.setTimeout(() => setCacheClearedNotice(false), 1800);
    });
  }, []);

  return (
    <SettingsSection id="autofill" title={t(lang, 'settings.nav.autofill')}>
      <SettingsRow
        label={t(lang, 'settings.profile')}
        htmlFor={profileContentId}
        description={t(lang, 'settings.profileHint')}
      >
        <textarea
          id={profileContentId}
          data-profile-content
          rows={4}
          maxLength={MAX_PROFILE_CHARS}
          value={settings.autofillProfile}
          onChange={(event) => update({ autofillProfile: event.target.value })}
          className={`${INPUT_CLASSES} h-auto min-h-[76px] resize-y py-1.5 font-mono leading-snug`}
        />
      </SettingsRow>

      <SettingsRow
        label={t(lang, 'settings.autofillMode')}
        description={t(
          lang,
          settings.autofillMode === 'off' ? 'settings.modeHint.off' : 'settings.modeHint.suggest',
        )}
        control={
          <SegmentedControl
            ariaLabel={t(lang, 'settings.autofillMode')}
            value={currentMode}
            onChange={(value) =>
              update({ autofillMode: value === 'off' ? 'off' : 'suggest' })
            }
            options={[
              {
                value: 'on',
                label: t(lang, 'settings.mode.on'),
                dataAttr: { 'data-autofill-mode': 'on' },
              },
              {
                value: 'off',
                label: t(lang, 'settings.mode.off'),
                dataAttr: { 'data-autofill-mode': 'off' },
              },
            ]}
          />
        }
      />

      <SettingsRow
        label={
          cacheCount > 0
            ? `${t(lang, 'settings.siteCache')} ${t(lang, 'settings.siteCacheCount', { count: cacheCount })}`
            : t(lang, 'settings.siteCache')
        }
        description={t(lang, 'settings.siteCacheHint')}
        control={
          <div className="flex items-center gap-2">
            <Button
              tone="quiet"
              size="sm"
              data-action="clear-site-cache"
              disabled={cacheCount === 0}
              onClick={handleClearCache}
            >
              {t(lang, 'settings.clear')}
            </Button>
            <input
              type="checkbox"
              data-site-cache-toggle
              aria-label={t(lang, 'settings.siteCache')}
              className="tw-check"
              checked={settings.siteCacheEnabled}
              onChange={(event) => update({ siteCacheEnabled: event.target.checked })}
            />
          </div>
        }
      >
        {cacheClearedNotice ? (
          <Note tone="good" className="py-1 text-2xs">
            {t(lang, 'settings.cacheCleared')}
          </Note>
        ) : null}
      </SettingsRow>
    </SettingsSection>
  );
}
