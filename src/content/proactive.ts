// Top-frame proactive watcher for cookie banners and 3+ known form fields.
// Zero DOM reads, zero observers, and zero memory loads run before consent, on
// blocked sites, when autofill is off, or when `catProactive` is false.

import type { AutofillMode } from '~/shared/autofill';
import type { UiLanguage } from '~/shared/i18n';
import {
  hasKnownPersonField,
  isBlockedApplicationTitle,
  loadMemory,
  matchFieldFromMemory,
  topLevelDomain,
  type FormFieldSummary,
  type MemoryStore,
} from '~/shared/memory';
import type { CardFieldCheckReply, CatActionCheckReply, RuntimeMessage } from '~/shared/protocol';
import { evaluatePageSafety } from '~/shared/site-guard';
import { findCookieBanner, findCookieBannerIncremental, type FoundCookieBanner } from './cookie-banner';
import type { AutofillOverlayController } from './overlay';
import {
  extractSafetyMeta,
  extractSingleFieldForMemory,
  hasCardFieldInDocument,
  isElementVisiblyFillableDom,
  readFieldSectionHeading,
} from './snapshot';
import { isSensitiveField } from '~/shared/autofill';

export interface ProactiveWatcher {
  configure(next: {
    consented: boolean;
    autofillMode: AutofillMode;
    catProactive: boolean;
    blockedDomains: string[];
    lang: UiLanguage;
    catActionShortcut: string;
  }): void;
  handleCatActionCheck(scanBanner: boolean): Promise<CatActionCheckReply>;
  dispose(): void;
}

const BANNER_WATCH_MS = 10_000;
const BANNER_THROTTLE_MS = 1_000;
const BANNER_RETRY_DELAYS_MS = [500, 1_500, 3_000, 6_000] as const;
const FORM_WATCH_MS = 30_000;
const FORM_THROTTLE_MS = 1_000;
const RECOUNT_THROTTLE_MS = 300;

function isEligibleTextControl(
  el: Element,
  hostEl: Element | null,
): el is HTMLInputElement | HTMLTextAreaElement {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return false;
  if (el.disabled || el.readOnly) return false;
  if (hostEl && (el === hostEl || hostEl.contains(el))) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  const type = (el.type || '').trim().toLowerCase();
  return type === '' || type === 'text' || type === 'email' || type === 'tel' || type === 'url';
}

function countEmptyVisibleTextFields(hostEl: Element | null): (HTMLInputElement | HTMLTextAreaElement)[] {
  const found: (HTMLInputElement | HTMLTextAreaElement)[] = [];
  for (const node of document.querySelectorAll('input, textarea')) {
    if (!isEligibleTextControl(node, hostEl)) continue;
    if (node.value.trim().length > 0) continue;
    if (!isElementVisiblyFillableDom(node, hostEl)) continue;
    found.push(node);
  }
  return found;
}

function hasPasswordInput(container: Element | Document): boolean {
  for (const node of container.querySelectorAll('input[type="password"]')) {
    if (node instanceof HTMLInputElement && !node.disabled) {
      return true;
    }
  }
  return false;
}

export function createProactiveWatcher(options: {
  getHostEl: () => Element | null;
  getWindowRect: () => DOMRect | null;
  getOverlay: () => AutofillOverlayController;
  onTriggerArmy: () => void;
}): ProactiveWatcher {
  let consented = false;
  let autofillMode: AutofillMode = 'suggest';
  let catProactive = true;
  let blockedDomains: string[] = [];
  let lang: UiLanguage = 'en';
  let catActionShortcut = 'Alt+C';

  let started = false;
  let disposed = false;
  let bannerFound = false;
  let bannerDismissed = false;
  let formHintDismissed = false;
  let formHintDepleted = false;
  let bannerObserver: MutationObserver | null = null;
  let bannerStopTimer: number | null = null;
  let bannerScanTimer: number | null = null;
  let bannerRetryTimers: number[] = [];
  let bannerStyleListenerAttached = false;
  let lastBannerScanAt = 0;
  const hiddenBannerCandidates = new Set<HTMLElement>();
  const pendingBannerAdded = new Set<Element>();
  const pendingBannerStyled = new Set<Element>();
  let cachedKnownGroups: (HTMLInputElement | HTMLTextAreaElement)[][] = [];
  let valueListenersAttached = false;
  let recountTimer: number | null = null;
  let lastRecountAt = 0;
  let formObserver: MutationObserver | null = null;
  let formStopTimer: number | null = null;
  let formThrottleTimer: number | null = null;
  let lastFormCheckAt = 0;
  let idleHandle: number | null = null;
  let idleUsesRic = false;
  let formCheckInFlight = false;

  const isAllowed = (): boolean => {
    if (!consented || autofillMode === 'off') return false;
    const safety = evaluatePageSafety({
      url: location.href,
      title: document.title,
      blockedDomains,
    });
    return safety.allowAutofill && safety.category !== 'quizzes' && safety.category !== 'emails';
  };

  const onBannerTransitionOrAnimEnd = (event: Event): void => {
    if (disposed || bannerFound || bannerDismissed || !catProactive) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const hostEl = options.getHostEl();
    if (hostEl && (target === hostEl || hostEl.contains(target))) return;
    if (pendingBannerStyled.size < 200) pendingBannerStyled.add(target);
    scheduleIncrementalBannerScan();
  };

  const stopBannerWatch = (): void => {
    if (bannerObserver) {
      bannerObserver.disconnect();
      bannerObserver = null;
    }
    if (bannerStopTimer !== null) {
      clearTimeout(bannerStopTimer);
      bannerStopTimer = null;
    }
    if (bannerScanTimer !== null) {
      clearTimeout(bannerScanTimer);
      bannerScanTimer = null;
    }
    for (const id of bannerRetryTimers) {
      clearTimeout(id);
    }
    bannerRetryTimers = [];
    if (bannerStyleListenerAttached) {
      document.removeEventListener('transitionend', onBannerTransitionOrAnimEnd, true);
      document.removeEventListener('animationend', onBannerTransitionOrAnimEnd, true);
      bannerStyleListenerAttached = false;
    }
    pendingBannerAdded.clear();
    pendingBannerStyled.clear();
  };

  const recountCachedKnownFields = (): void => {
    if (disposed || !catProactive || !isAllowed() || formHintDismissed || formHintDepleted) return;
    if (!cachedKnownGroups.length) return;
    const overlay = options.getOverlay();
    if (overlay.hasBannerProposal()) return;

    const hostEl = options.getHostEl();
    let bestCount = 0;
    for (const group of cachedKnownGroups) {
      let emptyInGroup = 0;
      for (const el of group) {
        if (!el.isConnected) continue;
        if (!isEligibleTextControl(el, hostEl)) continue;
        if (el.value.trim().length > 0) continue;
        if (!isElementVisiblyFillableDom(el, hostEl)) continue;
        emptyInGroup += 1;
      }
      if (emptyInGroup > bestCount) bestCount = emptyInGroup;
    }

    if (bestCount >= 3) {
      if (!overlay.hasActiveSuggestions()) {
        overlay.showProactiveHint(bestCount, {
          lang,
          catActionShortcut,
          windowRect: options.getWindowRect(),
          getWindowRect: options.getWindowRect,
          onAction: () => options.onTriggerArmy(),
          onDismiss: () => {
            formHintDismissed = true;
            stopValueWatch();
          },
        });
      }
    } else {
      formHintDepleted = true;
      cachedKnownGroups = [];
      stopValueWatch();
      overlay.hideProactiveHint();
    }
  };

  const onPageValueChanged = (event: Event): void => {
    if (disposed || formHintDismissed || formHintDepleted || !cachedKnownGroups.length) return;
    const target = event.target;
    if (target instanceof Element) {
      const hostEl = options.getHostEl();
      if (hostEl && (target === hostEl || hostEl.contains(target))) return;
    }
    if (recountTimer !== null) return;
    const wait = Math.max(0, RECOUNT_THROTTLE_MS - (Date.now() - lastRecountAt));
    recountTimer = window.setTimeout(() => {
      recountTimer = null;
      lastRecountAt = Date.now();
      recountCachedKnownFields();
    }, wait);
  };

  const startValueWatch = (): void => {
    if (valueListenersAttached) return;
    valueListenersAttached = true;
    document.addEventListener('input', onPageValueChanged, { capture: true, passive: true });
    document.addEventListener('change', onPageValueChanged, { capture: true, passive: true });
  };

  const stopValueWatch = (): void => {
    if (recountTimer !== null) {
      clearTimeout(recountTimer);
      recountTimer = null;
    }
    if (valueListenersAttached) {
      document.removeEventListener('input', onPageValueChanged, { capture: true });
      document.removeEventListener('change', onPageValueChanged, { capture: true });
      valueListenersAttached = false;
    }
  };

  const stopFormWatch = (): void => {
    if (formObserver) {
      formObserver.disconnect();
      formObserver = null;
    }
    if (formStopTimer !== null) {
      clearTimeout(formStopTimer);
      formStopTimer = null;
    }
    if (formThrottleTimer !== null) {
      clearTimeout(formThrottleTimer);
      formThrottleTimer = null;
    }
  };

  const stopAll = (): void => {
    started = false;
    if (idleHandle !== null) {
      if (idleUsesRic && typeof cancelIdleCallback === 'function') {
        cancelIdleCallback(idleHandle);
      } else {
        clearTimeout(idleHandle);
      }
      idleHandle = null;
    }
    stopBannerWatch();
    stopFormWatch();
    stopValueWatch();
    cachedKnownGroups = [];
  };

  const presentBanner = (found: FoundCookieBanner): boolean => {
    const overlay = options.getOverlay();
    if (overlay.hasActiveSuggestions()) return false;
    bannerFound = true;
    stopBannerWatch();
    overlay.showBannerProposal(found, {
      lang,
      catActionShortcut,
      onDismiss: () => {
        bannerDismissed = true;
        void checkFormForHint();
      },
      onGone: () => {
        void checkFormForHint();
      },
    });
    return true;
  };

  const tryShowBanner = (): boolean => {
    if (disposed || !isAllowed() || bannerDismissed) return false;
    if (options.getOverlay().hasActiveSuggestions()) return false;
    lastBannerScanAt = Date.now();
    const found = findCookieBanner(options.getHostEl(), hiddenBannerCandidates);
    return found ? presentBanner(found) : false;
  };

  const tryShowBannerIncremental = (): boolean => {
    if (disposed || !isAllowed() || bannerFound || bannerDismissed) return false;
    if (options.getOverlay().hasActiveSuggestions()) return false;
    const addedNodes = [...pendingBannerAdded];
    const styleChangedNodes = [...pendingBannerStyled];
    pendingBannerAdded.clear();
    pendingBannerStyled.clear();
    lastBannerScanAt = Date.now();
    const found = findCookieBannerIncremental({
      hostEl: options.getHostEl(),
      addedNodes,
      styleChangedNodes,
      hiddenCandidates: hiddenBannerCandidates,
    });
    return found ? presentBanner(found) : false;
  };

  const scheduleIncrementalBannerScan = (): void => {
    if (bannerScanTimer !== null || bannerFound || bannerDismissed || disposed) return;
    const wait = Math.max(0, BANNER_THROTTLE_MS - (Date.now() - lastBannerScanAt));
    bannerScanTimer = window.setTimeout(() => {
      bannerScanTimer = null;
      tryShowBannerIncremental();
    }, wait);
  };

  const checkFormForHint = async (): Promise<void> => {
    if (
      disposed ||
      !catProactive ||
      !isAllowed() ||
      formHintDismissed ||
      formHintDepleted ||
      formCheckInFlight
    ) {
      return;
    }
    const overlay = options.getOverlay();
    if (overlay.hasBannerProposal() || overlay.hasActiveSuggestions()) return;

    // Step 1 (cheap, zero memory read, zero page text read): count empty visible text fields.
    const hostEl = options.getHostEl();
    const emptyFields = countEmptyVisibleTextFields(hostEl);
    if (emptyFields.length < 3) return;

    // Skip obvious search / login / newsletter pages by title alone.
    if (isBlockedApplicationTitle(document.title)) return;

    // Group fields by their owning <form> (or closest section / document fallback).
    const groups = new Map<Element | Document, (HTMLInputElement | HTMLTextAreaElement)[]>();
    for (const el of emptyFields) {
      const key =
        el.form ?? el.closest('form, [role="form"], dialog, [role="dialog"]') ?? document;
      const list = groups.get(key);
      if (list) list.push(el);
      else groups.set(key, [el]);
    }
    const candidateGroups = [...groups.entries()].filter(([, list]) => list.length >= 3);
    if (!candidateGroups.length) return;

    formCheckInFlight = true;
    try {
      // Check card fields in top frame first (zero memory load).
      const hostId = hostEl?.id || 'tabwhisker-host';
      if (hasCardFieldInDocument(hostEl, hostId)) return;

      // Also ask background whether any iframe holds a bank card field (v13 rule).
      const cardReply = (await chrome.runtime
        .sendMessage({ type: 'has-any-card-field' } satisfies RuntimeMessage)
        .catch(() => null)) as CardFieldCheckReply | null;
      if (cardReply?.hasCard) return;

      if (disposed || !catProactive || !isAllowed() || formHintDismissed) return;
      if (overlay.hasBannerProposal() || overlay.hasActiveSuggestions()) return;

      // Only now read memory.
      const memory: MemoryStore = await loadMemory();
      const domain = topLevelDomain(location.href);
      const nextKnownGroups: (HTMLInputElement | HTMLTextAreaElement)[][] = [];
      let bestCount = 0;

      for (const [scope, fields] of candidateGroups) {
        if (scope instanceof Element && hasPasswordInput(scope)) continue;
        if (scope === document && hasPasswordInput(document)) continue;

        const summaries: FormFieldSummary[] = [];
        const matchedEls: (HTMLInputElement | HTMLTextAreaElement)[] = [];
        let blockedHeading = false;

        for (const el of fields) {
          const meta = extractSingleFieldForMemory(el, hostId, hostEl);
          if (!meta || meta.hasCardFieldInForm) {
            blockedHeading = true;
            break;
          }
          if (isBlockedApplicationTitle(meta.section)) {
            blockedHeading = true;
            break;
          }
          const liveSection = readFieldSectionHeading(el, hostId);
          if (isSensitiveField(extractSafetyMeta(el, meta.label, liveSection))) continue;
          summaries.push(meta);

          const match = matchFieldFromMemory(meta, memory, {
            topLevelDomain: domain,
            allowMemory: true,
            hasSiblingFirstName: meta.hasSiblingFirstName,
            hasSiblingFirstOrFullNameInSection: meta.hasSiblingFirstOrFullNameInSection,
            hasSiblingFirstOrFullNameInGroup: meta.hasSiblingFirstOrFullNameInGroup,
            hasCardFieldInForm: meta.hasCardFieldInForm,
          });
          if (match) matchedEls.push(el);
        }

        if (blockedHeading) continue;
        if (!hasKnownPersonField(summaries)) continue;
        if (matchedEls.length >= 3) {
          nextKnownGroups.push(matchedEls);
          if (matchedEls.length > bestCount) bestCount = matchedEls.length;
        }
      }

      if (bestCount >= 3 && !overlay.hasBannerProposal() && !overlay.hasActiveSuggestions()) {
        cachedKnownGroups = nextKnownGroups;
        lastRecountAt = Date.now();
        startValueWatch();
        overlay.showProactiveHint(bestCount, {
          lang,
          catActionShortcut,
          windowRect: options.getWindowRect(),
          getWindowRect: options.getWindowRect,
          onAction: () => options.onTriggerArmy(),
          onDismiss: () => {
            formHintDismissed = true;
            stopValueWatch();
          },
        });
      }
    } finally {
      formCheckInFlight = false;
    }
  };

  const startObservers = (): void => {
    if (disposed || started || !catProactive || !isAllowed()) return;
    started = true;

    const runInitial = (): void => {
      idleHandle = null;
      if (disposed || !catProactive || !isAllowed()) return;

      // 1. Cookie banner check first; stop observer as soon as found or after 10s.
      const showedBanner = tryShowBanner();
      if (!showedBanner && !bannerFound && !bannerDismissed) {
        const root = document.documentElement ?? document.body;
        if (root && typeof MutationObserver === 'function') {
          bannerObserver = new MutationObserver((records) => {
            if (bannerFound || bannerDismissed) return;
            const hostEl = options.getHostEl();
            let sawElement = false;
            for (const rec of records) {
              for (const added of rec.addedNodes) {
                if (!(added instanceof Element)) continue;
                if (hostEl && (added === hostEl || hostEl.contains(added))) continue;
                sawElement = true;
                if (pendingBannerAdded.size < 200) pendingBannerAdded.add(added);
              }
            }
            if (sawElement) scheduleIncrementalBannerScan();
          });
          bannerObserver.observe(root, { childList: true, subtree: true });
          bannerStopTimer = window.setTimeout(stopBannerWatch, BANNER_WATCH_MS);
        }
        // Retry for fade-in banners that only flip a CSS class after load.
        bannerRetryTimers = BANNER_RETRY_DELAYS_MS.map((delayMs) =>
          window.setTimeout(() => {
            if (!bannerFound && !bannerDismissed && !disposed) {
              tryShowBannerIncremental();
            }
          }, delayMs),
        );
        document.addEventListener('transitionend', onBannerTransitionOrAnimEnd, true);
        document.addEventListener('animationend', onBannerTransitionOrAnimEnd, true);
        bannerStyleListenerAttached = true;
      }

      // 2. Proactive form check (only shows if no banner proposal is active).
      void checkFormForHint();
      const root = document.documentElement ?? document.body;
      if (root && typeof MutationObserver === 'function') {
        const scheduleFormCheck = (): void => {
          if (formHintDismissed || formThrottleTimer !== null) return;
          const wait = Math.max(0, FORM_THROTTLE_MS - (Date.now() - lastFormCheckAt));
          formThrottleTimer = window.setTimeout(() => {
            formThrottleTimer = null;
            lastFormCheckAt = Date.now();
            void checkFormForHint();
          }, wait);
        };
        formObserver = new MutationObserver((records) => {
          if (formHintDismissed) {
            stopFormWatch();
            return;
          }
          for (const rec of records) {
            for (const added of rec.addedNodes) {
              if (!(added instanceof Element)) continue;
              const hostEl = options.getHostEl();
              if (hostEl && (added === hostEl || hostEl.contains(added))) continue;
              if (
                added.tagName === 'FORM' ||
                added.querySelector?.('form')
              ) {
                formHintDepleted = false;
                scheduleFormCheck();
                return;
              }
            }
          }
        });
        formObserver.observe(root, { childList: true, subtree: true });
        formStopTimer = window.setTimeout(stopFormWatch, FORM_WATCH_MS);
      }
    };

    if (typeof requestIdleCallback === 'function') {
      idleUsesRic = true;
      idleHandle = requestIdleCallback(runInitial, { timeout: 1200 });
    } else {
      idleUsesRic = false;
      idleHandle = window.setTimeout(runInitial, 150);
    }
  };

  return {
    configure(next): void {
      consented = next.consented;
      autofillMode = next.autofillMode;
      catProactive = next.catProactive;
      blockedDomains = next.blockedDomains;
      lang = next.lang;
      catActionShortcut = next.catActionShortcut;

      if (!consented || autofillMode === 'off' || !catProactive || !isAllowed()) {
        stopAll();
        if (!consented || autofillMode === 'off' || !isAllowed()) {
          options.getOverlay().hideBannerProposal();
          options.getOverlay().hideProactiveHint();
        } else if (!catProactive) {
          options.getOverlay().hideBannerProposal();
          options.getOverlay().hideProactiveHint();
        }
        return;
      }
      startObservers();
    },

    async handleCatActionCheck(scanBanner: boolean): Promise<CatActionCheckReply> {
      const overlay = options.getOverlay();
      if (!isAllowed()) {
        return { ok: true, handled: false };
      }

      // 1. Active suggestions win first (respects 400ms rolling cooldown for held alt + c).
      if (overlay.hasActiveSuggestions()) {
        const res = await overlay.confirmAll(true);
        return {
          ok: true,
          handled: res.handled,
          ...(res.blockedByCooldown ? { blockedByCooldown: true } : {}),
        };
      }

      // 2. Existing banner proposal.
      if (overlay.hasBannerProposal()) {
        await overlay.knockBanner();
        return { ok: true, handled: true };
      }

      // 3. Always scan for a cookie banner on the moment (even when catProactive is off or 10s ended).
      if (scanBanner) {
        const found = findCookieBanner(options.getHostEl());
        if (found) {
          overlay.showBannerProposal(found, {
            lang,
            catActionShortcut,
            onDismiss: () => {
              bannerDismissed = true;
            },
            onGone: () => {
              if (catProactive) void checkFormForHint();
            },
          });
          await overlay.knockBanner();
          return { ok: true, handled: true };
        }
      }

      // 4. Pulse proactive hint down if showing before handing off to army fill.
      if (overlay.hasProactiveHint()) {
        overlay.pulseHintDown();
        await new Promise((resolve) => window.setTimeout(resolve, 130));
      }
      return { ok: true, handled: false };
    },

    dispose(): void {
      disposed = true;
      stopAll();
    },
  };
}
