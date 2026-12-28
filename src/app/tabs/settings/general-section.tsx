import { useCallback, useId, useState } from 'react';
import { Button, INPUT_CLASSES, Note } from '~/app/components/bits';
import { IconChevronRight, IconClose } from '~/app/components/icons';
import { REPLY_LANGUAGES } from '~/llm/prompts';
import { ACCENT_PRESETS, normalizeHex } from '~/shared/accent';
import { revokeConsent } from '~/shared/consent';
import { t, UI_LANGUAGES, type UiLanguage } from '~/shared/i18n';
import type { RuntimeMessage } from '~/shared/protocol';
import type { Settings } from '~/shared/settings';
import { MAX_BLOCKED_DOMAINS, normalizeBlockedDomain } from '~/shared/site-guard';
import { SettingsRow, SettingsSection } from './layout';

export function GeneralSettingsSection({
  settings,
  lang,
  update,
}: {
  settings: Settings;
  lang: UiLanguage;
  update: (patch: Partial<Settings>) => void;
}): JSX.Element {
  const [draftBlockedDomain, setDraftBlockedDomain] = useState('');
  const [blockedDomainError, setBlockedDomainError] = useState<string | null>(null);
  const [confirmMode, setConfirmMode] = useState<'none' | 'withdraw' | 'erase'>('none');
  const [busyPrivacyAction, setBusyPrivacyAction] = useState(false);
  const uiLangId = useId();
  const replyLangId = useId();

  const handleWithdrawConsent = useCallback(async () => {
    setBusyPrivacyAction(true);
    try {
      const reply = (await chrome.runtime
        .sendMessage({ type: 'withdraw-consent' } satisfies RuntimeMessage)
        .catch(() => null)) as { ok?: boolean } | null;
      if (!reply?.ok) {
        await revokeConsent().catch(() => {});
        await chrome.storage?.session?.clear?.().catch(() => {});
      }
      setConfirmMode('none');
    } finally {
      setBusyPrivacyAction(false);
    }
  }, []);

  const handleEraseEverything = useCallback(async () => {
    setBusyPrivacyAction(true);
    try {
      const reply = (await chrome.runtime
        .sendMessage({ type: 'erase-everything' } satisfies RuntimeMessage)
        .catch(() => null)) as { ok?: boolean } | null;
      if (!reply?.ok) {
        await chrome.storage?.local?.clear?.().catch(() => {});
        await chrome.storage?.session?.clear?.().catch(() => {});
      }
      setConfirmMode('none');
    } finally {
      setBusyPrivacyAction(false);
    }
  }, []);

  const handleAddBlockedDomain = useCallback(() => {
    const normalized = normalizeBlockedDomain(draftBlockedDomain);
    if (!normalized) {
      setBlockedDomainError(t(lang, 'settings.blockedInvalid'));
      return;
    }
    if (settings.blockedDomains.includes(normalized)) {
      setBlockedDomainError(t(lang, 'settings.blockedDuplicate', { domain: normalized }));
      return;
    }
    if (settings.blockedDomains.length >= MAX_BLOCKED_DOMAINS) {
      setBlockedDomainError(t(lang, 'settings.blockedLimit', { max: MAX_BLOCKED_DOMAINS }));
      return;
    }
    setBlockedDomainError(null);
    setDraftBlockedDomain('');
    update({ blockedDomains: [...settings.blockedDomains, normalized] });
  }, [draftBlockedDomain, lang, settings.blockedDomains, update]);

  const handleRemoveBlockedDomain = useCallback(
    (domain: string) => {
      update({ blockedDomains: settings.blockedDomains.filter((d) => d !== domain) });
    },
    [settings.blockedDomains, update],
  );

  return (
    <div className="flex flex-col gap-3">
      <SettingsSection id="general" title={t(lang, 'settings.nav.general')}>
        <SettingsRow
          label={t(lang, 'settings.uiLanguage')}
          htmlFor={uiLangId}
          description={t(lang, 'settings.uiLanguageHint')}
          control={
            <select
              id={uiLangId}
              data-ui-language-select
              className={`${INPUT_CLASSES} w-auto max-w-full`}
              value={lang}
              onChange={(event) => update({ uiLanguage: event.target.value as UiLanguage })}
            >
              {UI_LANGUAGES.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.label}
                </option>
              ))}
            </select>
          }
        />

        <SettingsRow
          label={t(lang, 'settings.replyLanguage')}
          htmlFor={replyLangId}
          description={t(lang, 'settings.replyLanguageHint')}
          control={
            <select
              id={replyLangId}
              data-reply-language-select
              className={`${INPUT_CLASSES} w-auto max-w-full`}
              value={settings.replyLanguage}
              onChange={(event) => update({ replyLanguage: event.target.value })}
            >
              {REPLY_LANGUAGES.map((language) => (
                <option key={language} value={language}>
                  {language}
                </option>
              ))}
            </select>
          }
        />

        <SettingsRow
          label={t(lang, 'settings.accentColor')}
          control={
            <div className="flex flex-wrap items-center gap-1.5">
              {ACCENT_PRESETS.map((preset) => {
                const active = normalizeHex(settings.accent) === preset.hex;
                return (
                  <button
                    key={preset.hex}
                    type="button"
                    data-swatch={preset.name}
                    aria-pressed={active}
                    className={`h-5 w-5 cursor-pointer rounded-full border-2 p-0 transition-transform duration-100 active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
                      active
                        ? 'border-foreground ring-2 ring-surface ring-inset'
                        : 'border-transparent'
                    }`}
                    style={{ background: preset.hex }}
                    onClick={() => update({ accent: preset.hex })}
                    aria-label={preset.name}
                    title={preset.name}
                  />
                );
              })}
            </div>
          }
        />

        <details data-blocked-sites-section className="group">
          <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2.5 select-none text-xs font-medium text-foreground transition-colors duration-[120ms] hover:bg-elevated-hover focus-visible:outline-none">
            <span className="inline-flex text-subtle transition-transform duration-150 group-open:rotate-90 motion-reduce:transition-none">
              <IconChevronRight size={14} />
            </span>
            <span>{t(lang, 'settings.blockedSites')}</span>
            <span className="ml-auto font-mono text-2xs tabular-nums text-subtle">
              {settings.blockedDomains.length}
            </span>
          </summary>
          <div className="flex flex-col gap-2 border-t border-border px-3 py-2.5">
            <p className="m-0 text-2xs leading-snug text-subtle">{t(lang, 'settings.blockedSitesHint')}</p>
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="text"
                data-blocked-domain-input
                value={draftBlockedDomain}
                onChange={(event) => {
                  setDraftBlockedDomain(event.target.value);
                  setBlockedDomainError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    handleAddBlockedDomain();
                  }
                }}
                placeholder={t(lang, 'settings.blockedPlaceholder')}
                className={`${INPUT_CLASSES} min-w-[120px] flex-1 font-mono text-2xs`}
              />
              <Button
                tone="plain"
                size="sm"
                data-action="add-blocked-domain"
                onClick={handleAddBlockedDomain}
              >
                {t(lang, 'settings.block')}
              </Button>
            </div>
            {blockedDomainError ? <Note tone="bad">{blockedDomainError}</Note> : null}
            {settings.blockedDomains.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {settings.blockedDomains.map((domain) => (
                  <span
                    key={domain}
                    data-blocked-domain-chip={domain}
                    className="inline-flex items-center gap-1 rounded-sm border border-border bg-surface px-1.5 py-0.5 font-mono text-2xs text-foreground"
                  >
                    <span>{domain}</span>
                    <button
                      type="button"
                      aria-label={t(lang, 'settings.unblockSiteAria', { domain })}
                      onClick={() => handleRemoveBlockedDomain(domain)}
                      className="inline-flex cursor-pointer items-center border-0 bg-transparent p-0 text-subtle hover:text-foreground"
                    >
                      <IconClose size={14} className="h-3 w-3" />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        </details>
      </SettingsSection>

      <div className="flex flex-col gap-2 px-0.5">
        {confirmMode === 'withdraw' ? (
          <div data-withdraw-confirm>
            <Note
              tone="bad"
              className="flex flex-col gap-2 py-2 text-2xs"
            >
              <span>{t(lang, 'settings.withdrawConfirm')}</span>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  tone="plain"
                  size="sm"
                  data-action="withdraw-consent-confirm"
                  disabled={busyPrivacyAction}
                  onClick={() => void handleWithdrawConsent()}
                >
                  {t(lang, 'settings.withdrawConsent')}
                </Button>
                <Button
                  tone="quiet"
                  size="sm"
                  data-action="erase-everything-confirm"
                  disabled={busyPrivacyAction}
                  onClick={() => void handleEraseEverything()}
                >
                  {t(lang, 'settings.eraseEverything')}
                </Button>
                <Button
                  tone="quiet"
                  size="sm"
                  data-action="withdraw-consent-cancel"
                  disabled={busyPrivacyAction}
                  onClick={() => setConfirmMode('none')}
                >
                  {t(lang, 'memory.cancel')}
                </Button>
              </div>
            </Note>
          </div>
        ) : confirmMode === 'erase' ? (
          <div data-erase-everything-confirm>
            <Note
              tone="bad"
              className="flex flex-col gap-2 py-2 text-2xs"
            >
              <span>{t(lang, 'settings.eraseEverythingConfirm')}</span>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  tone="plain"
                  size="sm"
                  data-action="erase-everything-confirm"
                  disabled={busyPrivacyAction}
                  onClick={() => void handleEraseEverything()}
                >
                  {t(lang, 'settings.eraseEverything')}
                </Button>
                <Button
                  tone="quiet"
                  size="sm"
                  data-action="erase-everything-cancel"
                  disabled={busyPrivacyAction}
                  onClick={() => setConfirmMode('none')}
                >
                  {t(lang, 'memory.cancel')}
                </Button>
              </div>
            </Note>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              tone="plain"
              size="sm"
              data-action="withdraw-consent"
              onClick={() => setConfirmMode('withdraw')}
            >
              {t(lang, 'settings.withdrawConsent')}
            </Button>
            <Button
              tone="quiet"
              size="sm"
              data-action="erase-everything"
              onClick={() => setConfirmMode('erase')}
            >
              {t(lang, 'settings.eraseEverything')}
            </Button>
          </div>
        )}
      </div>

      <p className="m-0 px-0.5 text-2xs leading-snug text-subtle">
        {t(lang, 'settings.privacyFooter')}
      </p>
    </div>
  );
}
