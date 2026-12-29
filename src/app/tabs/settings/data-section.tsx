// settings section 5: your data (withdraw consent, erase everything, blocked sites).

import { useCallback, useState } from 'react';
import { IconChevronRight, IconClose } from '~/app/components/icons';
import { revokeConsent } from '~/shared/consent';
import { t, type UiLanguage } from '~/shared/i18n';
import type { RuntimeMessage } from '~/shared/protocol';
import type { Settings } from '~/shared/settings';
import { MAX_BLOCKED_DOMAINS, normalizeBlockedDomain } from '~/shared/site-guard';

export function DataSettingsSection({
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
    <section className="set" data-settings-section="data">
      <h3>{t(lang, 'settings.secData')}</h3>

      {confirmMode === 'withdraw' ? (
        <div data-withdraw-confirm className="data-confirm">
          <span className="data-confirm-text" role="alert">
            {t(lang, 'settings.withdrawConfirm')}
          </span>
          <div className="data-actions">
            <button
              type="button"
              className="key sm"
              data-action="withdraw-consent-confirm"
              disabled={busyPrivacyAction}
              onClick={() => void handleWithdrawConsent()}
            >
              {t(lang, 'settings.withdrawConsent')}
            </button>
            <button
              type="button"
              className="say bad"
              data-action="erase-everything-confirm"
              disabled={busyPrivacyAction}
              onClick={() => void handleEraseEverything()}
            >
              {t(lang, 'settings.eraseEverything')}
            </button>
            <button
              type="button"
              className="say"
              data-action="withdraw-consent-cancel"
              disabled={busyPrivacyAction}
              onClick={() => setConfirmMode('none')}
            >
              {t(lang, 'memory.cancel')}
            </button>
          </div>
        </div>
      ) : confirmMode === 'erase' ? (
        <div data-erase-everything-confirm className="data-confirm">
          <span className="data-confirm-text" role="alert">
            {t(lang, 'settings.eraseEverythingConfirm')}
          </span>
          <div className="data-actions">
            <button
              type="button"
              className="key sm"
              data-action="erase-everything-confirm"
              disabled={busyPrivacyAction}
              onClick={() => void handleEraseEverything()}
            >
              {t(lang, 'settings.eraseEverything')}
            </button>
            <button
              type="button"
              className="say"
              data-action="erase-everything-cancel"
              disabled={busyPrivacyAction}
              onClick={() => setConfirmMode('none')}
            >
              {t(lang, 'memory.cancel')}
            </button>
          </div>
        </div>
      ) : (
        <div className="data-actions">
          <button
            type="button"
            className="key"
            data-action="withdraw-consent"
            onClick={() => setConfirmMode('withdraw')}
          >
            {t(lang, 'settings.withdrawConsent')}
          </button>
          <button
            type="button"
            className="say bad"
            data-action="erase-everything"
            onClick={() => setConfirmMode('erase')}
          >
            {t(lang, 'settings.eraseEverything')}
          </button>
        </div>
      )}

      <details className="fold" data-blocked-sites-section style={{ marginTop: '18px' }}>
        <summary>
          <span className="fold-chev">
            <IconChevronRight size={14} />
          </span>
          <b style={{ fontSize: '15px', fontWeight: 600 }}>{t(lang, 'settings.blockedSites')}</b>
          <span className="fold-count">{settings.blockedDomains.length}</span>
        </summary>
        <div className="fold-body">
          <p className="soft" style={{ fontSize: '13.5px' }}>
            {t(lang, 'settings.blockedSitesHint')}
          </p>
          <div className="find" style={{ margin: 0 }}>
            <input
              type="text"
              data-blocked-domain-input
              className="field mono"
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
              aria-label={t(lang, 'settings.blockedPlaceholder')}
            />
            <button
              type="button"
              className="key"
              data-action="add-blocked-domain"
              onClick={handleAddBlockedDomain}
            >
              {t(lang, 'settings.block')}
            </button>
          </div>
          {blockedDomainError ? (
            <p className="status-line bad" role="alert">
              {blockedDomainError}
            </p>
          ) : null}
          {settings.blockedDomains.length > 0 ? (
            <div className="blocked-list">
              {settings.blockedDomains.map((domain) => (
                <span key={domain} data-blocked-domain-chip={domain} className="chip">
                  <span className="chip-label">{domain}</span>
                  <button
                    type="button"
                    className="chip-x"
                    aria-label={t(lang, 'settings.unblockSiteAria', { domain })}
                    onClick={() => handleRemoveBlockedDomain(domain)}
                  >
                    <IconClose size={14} />
                  </button>
                </span>
              ))}
            </div>
          ) : null}
        </div>
      </details>

      <p className="privacy-foot">{t(lang, 'settings.privacyFooter')}</p>
    </section>
  );
}
