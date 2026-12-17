import { useCallback, useEffect, useId, useState } from 'react';
import { Button, INPUT_CLASSES, Note, SegmentedControl } from '~/app/components/bits';
import { IconChevronRight, IconPlus } from '~/app/components/icons';
import { AUTOFILL_SCOPES } from '~/shared/autofill';
import { t, type I18nKey, type UiLanguage } from '~/shared/i18n';
import { PROFILE_TEMPLATES, type AutofillProfile, type Settings } from '~/shared/settings';
import { clearSiteCache, loadSiteCache } from '~/shared/site-cache';
import { sanitizeBlockedDomains } from '~/shared/site-guard';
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
  const overlayOpacityId = useId();
  const profileContentId = useId();
  const profileDomainsId = useId();
  const overlayPct = Math.round(settings.autofillOverlayOpacity * 100);
  const currentMode = settings.autofillMode === 'off' ? 'off' : 'on';

  const [cacheCount, setCacheCount] = useState(0);
  const [cacheClearedNotice, setCacheClearedNotice] = useState(false);

  const activeProfile =
    settings.profiles.find((p) => p.id === settings.activeProfileId) ?? settings.profiles[0]!;
  const [draftDomains, setDraftDomains] = useState((activeProfile.allowedDomains ?? []).join(', '));

  useEffect(() => {
    setDraftDomains((activeProfile.allowedDomains ?? []).join(', '));
  }, [activeProfile.id, activeProfile.allowedDomains]);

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

  const handleSelectProfile = useCallback(
    (profileId: string) => {
      const next = settings.profiles.find((p) => p.id === profileId);
      if (!next) return;
      update({
        activeProfileId: next.id,
        autofillProfile: next.content,
      });
    },
    [settings.profiles, update],
  );

  const handleCreateProfile = useCallback(() => {
    const existingNames = new Set(settings.profiles.map((p) => p.name.toLowerCase()));
    const tpl = PROFILE_TEMPLATES.find((item) => !existingNames.has(item.name.toLowerCase()));
    let name = tpl?.name ?? `profile ${settings.profiles.length + 1}`;
    let counter = settings.profiles.length + 1;
    while (existingNames.has(name.toLowerCase())) {
      counter += 1;
      name = `profile ${counter}`;
    }
    const created: AutofillProfile = {
      id: `profile-${Date.now().toString(36)}`,
      name,
      content: tpl?.content ?? PROFILE_TEMPLATES[0]!.content,
    };
    update({
      profiles: [...settings.profiles, created],
      activeProfileId: created.id,
      autofillProfile: created.content,
    });
  }, [settings.profiles, update]);

  const handleDeleteProfile = useCallback(() => {
    if (settings.profiles.length <= 1) return;
    const remaining = settings.profiles.filter((p) => p.id !== activeProfile.id);
    const fallback = remaining[0]!;
    update({
      profiles: remaining,
      activeProfileId: fallback.id,
      autofillProfile: fallback.content,
    });
  }, [activeProfile.id, settings.profiles, update]);

  const handleProfileContentChange = useCallback(
    (content: string) => {
      const nextProfiles = settings.profiles.map((p) =>
        p.id === activeProfile.id ? { ...p, content } : p,
      );
      update({
        profiles: nextProfiles,
        autofillProfile: content,
      });
    },
    [activeProfile.id, settings.profiles, update],
  );

  const commitProfileDomains = useCallback(
    (raw: string) => {
      const cleaned = sanitizeBlockedDomains(raw.split(','));
      const nextProfiles = settings.profiles.map((p) => {
        if (p.id !== activeProfile.id) return p;
        if (cleaned.length === 0) {
          const { allowedDomains: _omit, ...rest } = p;
          return rest;
        }
        return { ...p, allowedDomains: cleaned };
      });
      setDraftDomains(cleaned.join(', '));
      update({ profiles: nextProfiles });
    },
    [activeProfile.id, settings.profiles, update],
  );

  return (
    <SettingsSection id="autofill" title={t(lang, 'settings.nav.autofill')}>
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
        label={t(lang, 'settings.defaultScope')}
        description={t(lang, `settings.scopeHint.${settings.autofillDefaultScope}` as I18nKey)}
        control={
          <SegmentedControl
            ariaLabel={t(lang, 'settings.defaultScope')}
            value={settings.autofillDefaultScope}
            onChange={(value) => update({ autofillDefaultScope: value })}
            options={AUTOFILL_SCOPES.map((scopeOption) => ({
              value: scopeOption,
              label: t(lang, `settings.scope.${scopeOption}` as I18nKey),
              dataAttr: { 'data-autofill-scope-setting': scopeOption },
            }))}
          />
        }
      />

      <SettingsRow
        label={t(lang, 'settings.tabToAccept')}
        description={t(lang, 'settings.tabToAcceptHint')}
        control={
          <input
            type="checkbox"
            data-autofill-tab
            aria-label={t(lang, 'settings.tabToAccept')}
            className="tw-check"
            checked={settings.autofillTabToAccept}
            onChange={(event) => update({ autofillTabToAccept: event.target.checked })}
          />
        }
      />

      <SettingsRow
        label={t(lang, 'settings.statusAlerts')}
        description={t(lang, 'settings.statusAlertsHint')}
        control={
          <input
            type="checkbox"
            data-autofill-alerts
            aria-label={t(lang, 'settings.statusAlerts')}
            className="tw-check"
            checked={settings.autofillStatusAlerts}
            onChange={(event) => update({ autofillStatusAlerts: event.target.checked })}
          />
        }
      />

      <SettingsRow
        label={t(lang, 'settings.borderOpacity')}
        htmlFor={overlayOpacityId}
        description={t(lang, 'settings.borderOpacityHint')}
        control={
          <div className="flex items-center gap-2">
            <input
              id={overlayOpacityId}
              data-autofill-opacity
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={settings.autofillOverlayOpacity}
              onChange={(event) =>
                update({ autofillOverlayOpacity: Number(event.target.value) })
              }
              aria-valuetext={
                overlayPct === 0 ? t(lang, 'settings.transparent') : `${overlayPct}%`
              }
              className="tw-fader w-20"
            />
            <span className="min-w-[60px] text-right font-mono text-2xs tabular-nums text-muted">
              {overlayPct === 0 ? t(lang, 'settings.transparent') : `${overlayPct}%`}
            </span>
          </div>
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

      <details data-profiles-section className="group">
        <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2.5 select-none text-xs font-medium text-foreground transition-colors duration-[120ms] hover:bg-elevated-hover focus-visible:outline-none">
          <span className="inline-flex text-subtle transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none">
            <IconChevronRight size={14} />
          </span>
          <span>{t(lang, 'settings.section.profiles')}</span>
          <span className="ml-auto font-mono text-2xs text-subtle">{activeProfile.name}</span>
        </summary>
        <div className="flex flex-col gap-2.5 border-t border-border px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <select
              data-profile-select
              aria-label={t(lang, 'settings.section.profiles')}
              className={`${INPUT_CLASSES} min-w-[120px] flex-1`}
              value={activeProfile.id}
              onChange={(event) => handleSelectProfile(event.target.value)}
            >
              {settings.profiles.map((profile) => (
                <option key={profile.id} value={profile.id}>
                  {profile.name}
                </option>
              ))}
            </select>
            <Button
              tone="quiet"
              size="sm"
              data-action="new-profile"
              onClick={handleCreateProfile}
            >
              <IconPlus size={14} />
              <span>{t(lang, 'settings.newProfile')}</span>
            </Button>
            <Button
              tone="quiet"
              size="sm"
              data-action="delete-profile"
              disabled={settings.profiles.length <= 1}
              onClick={handleDeleteProfile}
            >
              {t(lang, 'settings.delete')}
            </Button>
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor={profileContentId} className="text-xs font-medium text-foreground">
              {t(lang, 'settings.profileLabel', { name: activeProfile.name })}
            </label>
            <p className="m-0 text-2xs leading-snug text-subtle">{t(lang, 'settings.profileHint')}</p>
            <textarea
              id={profileContentId}
              data-profile-content
              rows={4}
              maxLength={2000}
              value={activeProfile.content}
              onChange={(event) => handleProfileContentChange(event.target.value)}
              className={`${INPUT_CLASSES} h-auto min-h-[76px] resize-y py-1.5 font-mono leading-snug`}
            />
          </div>

          <div className="flex flex-col gap-1">
            <label htmlFor={profileDomainsId} className="text-xs font-medium text-foreground">
              {t(lang, 'settings.profileAllowedDomains')}
            </label>
            <p className="m-0 text-2xs leading-snug text-subtle">
              {t(lang, 'settings.profileAllowedDomainsHint')}
            </p>
            <input
              id={profileDomainsId}
              type="text"
              data-profile-domains
              value={draftDomains}
              onChange={(event) => setDraftDomains(event.target.value)}
              onBlur={(event) => commitProfileDomains(event.target.value)}
              placeholder="work.example.com"
              spellCheck={false}
              className={`${INPUT_CLASSES} font-mono text-2xs`}
            />
          </div>
        </div>
      </details>
    </SettingsSection>
  );
}
