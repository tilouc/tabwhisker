// Lazy per-frame cat & remember-bubble watcher.
// Zero DOM nodes, zero storage reads, zero memory loads, and zero page scans
// run before the user's first focusin inside an eligible text/textarea field.

import { isSensitiveField, type AutofillMode } from '~/shared/autofill';
import { CONSENT_KEY, hasValidConsent } from '~/shared/consent';
import type { UiLanguage } from '~/shared/i18n';
import {
  buildRememberCandidates,
  coerceMemoryStore,
  isApplicationTitle,
  isBlockedApplicationTitle,
  loadMemory,
  matchFieldFromMemory,
  MEMORY_KEY,
  topLevelDomain,
  type MemoryStore,
  type RememberFieldInput,
} from '~/shared/memory';
import type { RuntimeMessage, TopDomainReply } from '~/shared/protocol';
import { coerceSettings, SETTINGS_KEY } from '~/shared/settings';
import { evaluatePageSafety } from '~/shared/site-guard';
import type { AutofillOverlayController } from './overlay';
import {
  extractSafetyMeta,
  extractSingleFieldForMemory,
  inspectFormFlags,
  isElementVisiblyFillableDom,
} from './snapshot';

export interface CatController {
  /** records an initial value placed by cat or AI so unchanged fills are skipped by the remember bubble. */
  recordAutoFilled(el: HTMLElement, value: string): void;
  /** tears down any transient watcher timers on pagehide. */
  dispose(): void;
}

function isCatEligibleDomInput(
  el: Element | null,
  hostEl: Element | null,
): el is HTMLInputElement | HTMLTextAreaElement {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return false;
  if (el.disabled || el.readOnly) return false;
  if (hostEl && (el === hostEl || hostEl.contains(el))) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  const type = (el.type || '').trim().toLowerCase();
  return type === '' || type === 'text' || type === 'email' || type === 'tel' || type === 'url';
}

export function attachLazyCatController(options: {
  isTopFrame: boolean;
  hostId: string;
  getHostEl: () => Element | null;
  getOverlay: () => AutofillOverlayController;
  hasOverlay: () => boolean;
}): CatController {
  let consentChecked = false;
  let consented = false;
  let hydrated = false;
  let hydrating: Promise<void> | null = null;
  let storageSubscribed = false;
  let formWatcherAttached = false;
  let memory: MemoryStore | null = null;
  let autofillMode: AutofillMode = 'suggest';
  let blockedDomains: string[] = [];
  let lang: UiLanguage = 'en';
  let cachedTopDomain: string | null = null;
  let topDomainResolved = false;
  let blurFlushTimer: number | null = null;

  const autoFilledValues = new WeakMap<HTMLElement, string>();
  const dirtyFields = new Map<HTMLInputElement | HTMLTextAreaElement, RememberFieldInput>();

  const isRuntimeAlive = (): boolean => Boolean(chrome?.runtime?.id);

  const onChangeCapture = (event: Event): void => {
    if (!consented) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!isCatEligibleDomInput(target, options.getHostEl())) return;
    captureDirtyField(target);
  };

  const onFocusOutCapture = (event: FocusEvent): void => {
    if (!consented) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!isCatEligibleDomInput(target, options.getHostEl())) return;
    captureDirtyField(target);
    if (blurFlushTimer !== null) clearTimeout(blurFlushTimer);
    blurFlushTimer = window.setTimeout(() => {
      blurFlushTimer = null;
      flushCandidates(false);
    }, 250);
  };

  const onSubmitCapture = (event: SubmitEvent): void => {
    if (!consented) return;
    const form = event.target;
    if (form instanceof HTMLFormElement) {
      for (const el of form.querySelectorAll('input, textarea')) {
        if (isCatEligibleDomInput(el, options.getHostEl())) {
          captureDirtyField(el);
        }
      }
    }
    if (blurFlushTimer !== null) {
      clearTimeout(blurFlushTimer);
      blurFlushTimer = null;
    }
    flushCandidates(true);
  };

  const detachFormWatcher = (): void => {
    if (!formWatcherAttached) return;
    formWatcherAttached = false;
    document.removeEventListener('change', onChangeCapture, { capture: true });
    document.removeEventListener('focusout', onFocusOutCapture, { capture: true });
    document.removeEventListener('submit', onSubmitCapture, { capture: true });
  };

  const subscribeStorageOnce = (): void => {
    if (storageSubscribed || !chrome?.storage?.onChanged) return;
    storageSubscribed = true;
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      if (CONSENT_KEY in changes) {
        consentChecked = true;
        consented = hasValidConsent(changes[CONSENT_KEY]?.newValue);
        if (!consented) {
          detachFormWatcher();
          dirtyFields.clear();
          if (blurFlushTimer !== null) {
            clearTimeout(blurFlushTimer);
            blurFlushTimer = null;
          }
          hydrated = false;
          memory = null;
          if (options.hasOverlay()) {
            options.getOverlay().clear();
            options.getOverlay().hideStatus();
            options.getOverlay().clearLocalFilledMemoryValues();
          }
          return;
        }
      }
      if (!consented) return;
      if (MEMORY_KEY in changes) {
        memory = coerceMemoryStore(changes[MEMORY_KEY]?.newValue);
      }
      if (SETTINGS_KEY in changes) {
        const coerced = coerceSettings(changes[SETTINGS_KEY]?.newValue);
        autofillMode = coerced.autofillMode;
        blockedDomains = coerced.blockedDomains;
        lang = coerced.uiLanguage;
        if (options.hasOverlay()) {
          options.getOverlay().setLanguage(lang);
        }
      }
    });
  };

  const ensureConsentChecked = async (): Promise<boolean> => {
    subscribeStorageOnce();
    if (consentChecked) return consented;
    const stored = await chrome.storage.local
      .get(CONSENT_KEY)
      .catch(() => ({} as Record<string, unknown>));
    consentChecked = true;
    consented = hasValidConsent(stored[CONSENT_KEY]);
    return consented;
  };

  const ensureHydrated = async (): Promise<void> => {
    if (!consented) return;
    if (hydrated) return;
    if (hydrating) return hydrating;
    hydrating = (async () => {
      const [loadedMem, storedSettings, domain] = await Promise.all([
        loadMemory(),
        chrome.storage.local.get(SETTINGS_KEY).catch(() => ({} as Record<string, unknown>)),
        options.isTopFrame
          ? Promise.resolve(topLevelDomain(location.href))
          : (chrome.runtime
              .sendMessage({ type: 'get-top-domain' } satisfies RuntimeMessage)
              .then((reply) => {
                const parsed = reply as TopDomainReply | undefined;
                return parsed && 'domain' in parsed ? parsed.domain : null;
              })
              .catch(() => null)),
      ]);
      if (!consented) return;
      memory = loadedMem;
      if (storedSettings[SETTINGS_KEY]) {
        const coerced = coerceSettings(storedSettings[SETTINGS_KEY]);
        autofillMode = coerced.autofillMode;
        blockedDomains = coerced.blockedDomains;
        lang = coerced.uiLanguage;
      }
      cachedTopDomain = domain;
      topDomainResolved = true;
      hydrated = true;
      subscribeStorageOnce();
    })();
    try {
      await hydrating;
    } finally {
      hydrating = null;
    }
  };

  const isPageAllowedForMemory = (): { allowMemory: boolean; allowRemember: boolean } => {
    if (autofillMode === 'off') {
      return { allowMemory: false, allowRemember: false };
    }
    const localSafety = evaluatePageSafety({
      url: location.href,
      title: document.title,
      blockedDomains,
    });
    if (!localSafety.allowAutofill || localSafety.category === 'quizzes' || localSafety.category === 'emails') {
      return { allowMemory: false, allowRemember: false };
    }
    if (!options.isTopFrame && cachedTopDomain) {
      const topSafety = evaluatePageSafety({
        url: `https://${cachedTopDomain}/`,
        blockedDomains,
      });
      if (!topSafety.allowAutofill || topSafety.category === 'quizzes' || topSafety.category === 'emails') {
        return { allowMemory: false, allowRemember: false };
      }
    }
    return { allowMemory: true, allowRemember: true };
  };

  const captureDirtyField = (el: HTMLInputElement | HTMLTextAreaElement): void => {
    if (!consented || !memory || !topDomainResolved) return;
    const val = el.value.trim();
    if (val.length < 2) {
      dirtyFields.delete(el);
      return;
    }
    const meta = extractSingleFieldForMemory(el, options.hostId, options.getHostEl());
    if (!meta || meta.hasCardFieldInForm) {
      dirtyFields.delete(el);
      return;
    }
    if (isSensitiveField(extractSafetyMeta(el, meta.label, meta.section))) {
      dirtyFields.delete(el);
      return;
    }
    const initial = autoFilledValues.get(el);
    if (initial !== undefined && val === initial.trim()) {
      dirtyFields.delete(el);
      return;
    }
    dirtyFields.set(el, {
      kind: meta.kind,
      ...(meta.inputType ? { inputType: meta.inputType } : {}),
      ...(meta.autocomplete ? { autocomplete: meta.autocomplete } : {}),
      label: meta.label,
      ...(meta.name ? { name: meta.name } : {}),
      ...(meta.id ? { id: meta.id } : {}),
      ...(meta.placeholder ? { placeholder: meta.placeholder } : {}),
      ...(meta.section ? { section: meta.section } : {}),
      ...(meta.group ? { group: meta.group } : {}),
      value: el.value,
      ...(initial !== undefined ? { initialAutoFilledValue: initial } : {}),
    });
  };

  const flushCandidates = (submitted: boolean): void => {
    if (!consented || !isRuntimeAlive() || !memory || !topDomainResolved) return;
    const flags = isPageAllowedForMemory();
    if (!flags.allowRemember) return;

    const pageBlocked = isBlockedApplicationTitle(document.title);
    const refreshed: RememberFieldInput[] = [];
    let anyPersonField = false;
    let anyAppTitle = false;
    for (const [el, prev] of dirtyFields) {
      if (!el.isConnected) {
        dirtyFields.delete(el);
        continue;
      }
      const formFlags = inspectFormFlags(el, options.hostId, options.getHostEl());
      const hasApp = !pageBlocked && isApplicationTitle(document.title, prev.section, prev.group);
      if (formFlags.hasCardFieldInForm || (!formFlags.hasPersonFieldInForm && !hasApp)) {
        continue;
      }
      if (formFlags.hasPersonFieldInForm) anyPersonField = true;
      if (hasApp) anyAppTitle = true;
      const initial = autoFilledValues.get(el);
      refreshed.push({
        ...prev,
        value: el.value,
        ...(initial !== undefined ? { initialAutoFilledValue: initial } : {}),
      });
    }

    const candidates = buildRememberCandidates(refreshed, memory, {
      topLevelDomain: cachedTopDomain ?? location.href,
      allowMemory: flags.allowMemory,
      allowRemember: flags.allowRemember,
      pageTitle: document.title,
      hasPersonFieldInForm: anyPersonField,
      hasApplicationTitle: anyAppTitle,
      hasCardFieldInForm: false,
    });

    if (candidates.length > 0) {
      chrome.runtime
        .sendMessage({
          type: 'remember-candidates-update',
          candidates,
          ...(submitted ? { submitted: true } : {}),
        } satisfies RuntimeMessage)
        .catch(() => {});
    } else if (submitted) {
      chrome.runtime
        .sendMessage({ type: 'remember-form-submitted' } satisfies RuntimeMessage)
        .catch(() => {});
    }
  };

  const attachFormWatcherOnce = (): void => {
    if (formWatcherAttached || !consented) return;
    formWatcherAttached = true;

    document.addEventListener('change', onChangeCapture, { capture: true, passive: true });
    document.addEventListener('focusout', onFocusOutCapture, { capture: true, passive: true });
    document.addEventListener('submit', onSubmitCapture, { capture: true });
  };

  const onFocusIn = (event: FocusEvent): void => {
    if (!isRuntimeAlive()) return;
    const target = event.target instanceof Element ? event.target : document.activeElement;
    if (!isCatEligibleDomInput(target, options.getHostEl())) return;
    if (options.hasOverlay() && options.getOverlay().hasActiveSuggestions()) return;

    void (async () => {
      if (!(await ensureConsentChecked())) return;
      await ensureHydrated();
      if (!consented || !memory || !isRuntimeAlive()) return;
      if (options.hasOverlay() && options.getOverlay().hasActiveSuggestions()) return;
      const flags = isPageAllowedForMemory();
      if (!flags.allowMemory) return;

      attachFormWatcherOnce();

      if (document.activeElement !== target) return;
      if (target.value.trim().length > 0) return;
      if (options.hasOverlay() && options.getOverlay().isCatSuppressed(target)) return;

      const hostEl = options.getHostEl();
      if (!isElementVisiblyFillableDom(target, hostEl)) return;

      const meta = extractSingleFieldForMemory(target, options.hostId, hostEl);
      if (!meta || meta.hasCardFieldInForm) {
        if (options.hasOverlay()) options.getOverlay().hideCat(true);
        return;
      }
      if (isSensitiveField(extractSafetyMeta(target, meta.label, meta.section))) return;

      const match = matchFieldFromMemory(meta, memory, {
        topLevelDomain: cachedTopDomain,
        allowMemory: true,
        hasSiblingFirstName: meta.hasSiblingFirstName,
        hasSiblingFirstOrFullNameInSection: meta.hasSiblingFirstOrFullNameInSection,
        hasSiblingFirstOrFullNameInGroup: meta.hasSiblingFirstOrFullNameInGroup,
        hasCardFieldInForm: meta.hasCardFieldInForm,
      });
      if (!match) return;
      if (document.activeElement !== target || target.value.trim().length > 0) return;
      if (options.hasOverlay() && options.getOverlay().hasActiveSuggestions()) return;

      options.getOverlay().showCatMatch(target, match, {
        topDomain: cachedTopDomain,
        lang,
        hostEl,
        onAutoFilled: (el, value) => {
          autoFilledValues.set(el, value);
          dirtyFields.delete(el);
        },
      });
    })();
  };

  document.addEventListener('focusin', onFocusIn, { capture: true, passive: true });
  subscribeStorageOnce();

  return {
    recordAutoFilled(el: HTMLElement, value: string): void {
      autoFilledValues.set(el, value);
    },
    dispose(): void {
      detachFormWatcher();
      if (blurFlushTimer !== null) {
        clearTimeout(blurFlushTimer);
        blurFlushTimer = null;
      }
    },
  };
}
