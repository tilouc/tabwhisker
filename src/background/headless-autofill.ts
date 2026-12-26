// direct headless page autofill executed inside the service worker so the user
// can press the autofill shortcut on any page without ever opening the floating
// tabwhisker window.

import { capabilitiesFor } from '~/llm/anthropic';
import {
  checkChromeAiAvailability,
  CHROME_AI_DOWNLOAD_MESSAGE,
  isChromeAiUnavailableMessage,
} from '~/llm/chrome-ai';
import { fastModelFor, hasKey, keyFor } from '~/llm/models';
import {
  AUTOFILL_FULL_PAGE_WITHOUT_NOTE,
  AUTOFILL_WITHOUT_NOTE,
  autofillPrompt,
  STRUCTURED_AUTOFILL_FULL_PAGE_WITHOUT_NOTE,
  STRUCTURED_AUTOFILL_WITHOUT_NOTE,
  withFieldSnapshot,
} from '~/llm/prompts';
import { redactSecrets } from '~/llm/sse';
import { runStream } from '~/llm/stream';
import {
  AUTOFILL_RESPONSE_SCHEMA,
  extractAutofillPlan,
  extractPartialAutofillPlan,
  formatAutofillPlanContext,
  summarizeAutofillResult,
  type AutofillResult,
  type AutofillScope,
  type DomSnapshot,
} from '~/shared/autofill';
import { downscaleAndAnnotate, parseDataUrl } from '~/shared/image';
import {
  LAST_AUTOFILL_CONTEXT_KEY,
  type CaptureReply,
  type LastAutofillContext,
  type RuntimeMessage,
  type SnapshotReply,
  type SuggestionStyle,
} from '~/shared/protocol';
import {
  activeProfileText,
  DEFAULT_OVERLAY_OPACITY,
  loadKeys,
  loadSettings,
  type Settings,
} from '~/shared/settings';
import { formatShortcutDisplay } from '~/shared/shortcuts';
import {
  buildCachedPlan,
  loadSiteCache,
  recordSiteCacheHit,
  recordSitePlaybookLearning,
  siteKeyForUrl,
} from '~/shared/site-cache';
import { evaluatePageSafety } from '~/shared/site-guard';
import { imagePart, textPart, type Part, type Request, type Turn } from '~/shared/types';

export interface HeadlessDeps {
  ensureInjected(tab: chrome.tabs.Tab): Promise<boolean>;
  tell(tabId: number, message: RuntimeMessage): Promise<unknown>;
  captureTab(
    tab: chrome.tabs.Tab,
    includeSnapshot?: boolean,
    snapshotScope?: AutofillScope,
  ): Promise<CaptureReply>;
  openWindow(): Promise<boolean>;
  proxyChromeAi?(
    request: Omit<Request, 'signal'>,
    signal: AbortSignal,
  ): Promise<
    | { ok: true; text: string }
    | { ok: false; error: string; code?: 'unavailable' | 'downloadable' }
  >;
}

const activeRuns = new Map<number, AbortController>();
const badgeClearTimers = new Map<number, ReturnType<typeof setTimeout>>();

/** compact output budget for structured autofill plans (avoids runaway generations & reduces provider latency). */
const AUTOFILL_MAX_TOKENS = 4096;
/** larger output budget for full-page forms/QCMs (up to 80 actions without mid-JSON truncation). */
const AUTOFILL_MAX_TOKENS_PAGE = 8192;
/** minimum interval between streaming partial-plan re-parses when no closing brace arrived. */
const PREVIEW_PARSE_INTERVAL_MS = 65;

export const LAST_AUTOFILL_STATUS_KEY = 'last-autofill-status';
export { LAST_AUTOFILL_CONTEXT_KEY, type LastAutofillContext };

function updateToolbarBadge(
  tabId: number,
  text: string,
  tone: 'busy' | 'good' | 'bad' | 'info',
): void {
  try {
    const prevTimer = badgeClearTimers.get(tabId);
    if (prevTimer) {
      clearTimeout(prevTimer);
      badgeClearTimers.delete(tabId);
    }
    const badgeText =
      tone === 'busy' ? '…' : tone === 'good' ? '✓' : tone === 'info' ? 'i' : '!';
    const badgeColor =
      tone === 'busy'
        ? '#2563eb'
        : tone === 'good'
          ? '#16a34a'
          : tone === 'info'
            ? '#71717a'
            : '#dc2626';
    void chrome.action?.setBadgeText?.({ tabId, text: badgeText })?.catch?.(() => {});
    void chrome.action?.setBadgeBackgroundColor?.({ tabId, color: badgeColor })?.catch?.(() => {});
    void chrome.action?.setTitle?.({ tabId, title: `tabwhisker — ${text}` })?.catch?.(() => {});
    if (tone !== 'busy') {
      const clearMs = tone === 'bad' ? 5000 : tone === 'info' ? 4000 : 2800;
      const timer = setTimeout(() => {
        badgeClearTimers.delete(tabId);
        void chrome.action?.setBadgeText?.({ tabId, text: '' })?.catch?.(() => {});
      }, clearMs);
      badgeClearTimers.set(tabId, timer);
    }
  } catch {
    // ignore in unit tests / environments without chrome.action
  }
}

function recordLastStatus(text: string, tone: 'busy' | 'good' | 'bad' | 'info'): void {
  try {
    void chrome.storage?.session
      ?.set?.({ [LAST_AUTOFILL_STATUS_KEY]: { text, tone, at: Date.now() } })
      ?.catch?.(() => {});
  } catch {
    // ignore in test environments without chrome.storage.session
  }
}

function recordLastContext(context: Omit<LastAutofillContext, 'at'>): void {
  try {
    void chrome.storage?.session
      ?.set?.({ [LAST_AUTOFILL_CONTEXT_KEY]: { ...context, at: Date.now() } })
      ?.catch?.(() => {});
  } catch {
    // ignore in test environments without chrome.storage.session
  }
}

function isFatalProviderError(message: string): boolean {
  return (
    isChromeAiUnavailableMessage(message) ||
    /\b(401|403|429)\b|unauthorized|invalid.*api.?key|authentication|rate.?limit|quota|credit|billing|network|failed to fetch|unavailable in this browser/i.test(
      message,
    )
  );
}

function styleFromSettings(settings: Settings): SuggestionStyle {
  return {
    overlayOpacity: DEFAULT_OVERLAY_OPACITY,
    tabToAccept: true,
    accent: settings.accent,
    useCdpFallback: settings.trustedInputCdp,
    acceptShortcut: settings.shortcuts.acceptSuggestion,
    dismissShortcut: settings.shortcuts.dismissSuggestion,
  };
}

export async function runHeadlessAutofill(
  tab: chrome.tabs.Tab,
  deps: HeadlessDeps,
  scope: AutofillScope = 'viewport',
): Promise<void> {
  if (tab.id === undefined) return;
  const tabId = tab.id;

  // cancel any prior in-flight headless autofill on the same tab.
  activeRuns.get(tabId)?.abort();
  const controller = new AbortController();
  activeRuns.set(tabId, controller);

  const [settings, keys] = await Promise.all([loadSettings(), loadKeys()]);
  const sendStatus = (text: string, tone: 'busy' | 'good' | 'bad' | 'info') => {
    updateToolbarBadge(tabId, text, tone);
    recordLastStatus(text, tone);
    void deps.tell(tabId, {
      type: 'autofill-status',
      text,
      tone,
      overlayOpacity: DEFAULT_OVERLAY_OPACITY,
      accent: settings.accent,
      enabled: true,
    });
  };

  try {
    if (!hasKey(keys, settings.provider, settings.customBaseUrl)) {
      recordLastStatus('no api key configured — opening settings.', 'bad');
      await deps.openWindow();
      return;
    }

    // Site-level security gate BEFORE injecting, capturing, or spending LLM tokens.
    const preDecision = evaluatePageSafety({
      url: tab.url,
      title: tab.title,
      blockedDomains: settings.blockedDomains,
    });
    if (!preDecision.allowAutofill) {
      sendStatus(preDecision.reason ?? 'protected site — autofill disabled here.', 'bad');
      return;
    }

    if (!(await deps.ensureInjected(tab))) {
      updateToolbarBadge(tabId, 'cannot run on this browser page.', 'bad');
      recordLastStatus('cannot run on this page (chrome:// or restricted page).', 'bad');
      return;
    }
    if (controller.signal.aborted) return;

    const isFullPage = scope === 'page';
    const scopeTag = isFullPage ? 'full page · ' : '';
    const style = styleFromSettings(settings);
    const activeProfile = activeProfileText(settings);
    sendStatus(isFullPage ? 'reading full page…' : 'reading visible fields…', 'busy');

    let snapshot: DomSnapshot | null = null;
    let snapshotError: string | null = null;
    let imageBase64: string | null = null;
    let domOnlyFast = false;
    let attemptedSiteCache = false;

    // overlap site-cache load with the DOM snapshot roundtrip.
    const siteCachePromise = settings.siteCacheEnabled ? loadSiteCache() : null;

    const trySiteCacheReplay = async (
      snap: DomSnapshot,
      allowSiteCache: boolean,
    ): Promise<boolean> => {
      if (attemptedSiteCache || !settings.siteCacheEnabled || !allowSiteCache || !snap.fields.length) {
        return false;
      }
      attemptedSiteCache = true;
      const siteKey = siteKeyForUrl(snap.url);
      if (!siteKey) return false;
      const cache = (await siteCachePromise) ?? {};
      if (controller.signal.aborted) return true;
      const cachedPlan = buildCachedPlan(cache[siteKey], snap, activeProfile, 'default');
      if (!cachedPlan || cachedPlan.actions.length === 0) return false;

      if (settings.autofillMode === 'auto') {
        const cachedResult = (await deps.tell(tabId, {
          type: 'apply-autofill',
          plan: cachedPlan,
          useCdpFallback: settings.trustedInputCdp,
        })) as AutofillResult | null;
        const hasFailure =
          !cachedResult ||
          cachedResult.appliedCount < cachedPlan.actions.length ||
          Boolean(cachedResult.verification?.validationErrors?.length);
        if (!hasFailure) {
          void recordSiteCacheHit(siteKey);
          const undoHint =
            cachedResult.applyId && settings.shortcuts.undoAutofill
              ? ` · ${formatShortcutDisplay(settings.shortcuts.undoAutofill)} undo`
              : '';
          const statusText = `${scopeTag}cached · ${summarizeAutofillResult(cachedResult)}${undoHint}`;
          recordLastContext({
            url: snap.url,
            scope,
            mode: 'auto',
            status: statusText,
            tone: 'good',
            summary: formatAutofillPlanContext(cachedPlan),
            plan: cachedPlan,
          });
          sendStatus(statusText, 'good');
          return true;
        }
        // self-healing: cached replay hit stale/validation error -> fall through to LLM.
        return false;
      }

      await deps.tell(tabId, {
        type: 'set-suggestions',
        plan: cachedPlan,
        style,
        focusFirst: isFullPage && cachedPlan.actions.length > 1 ? false : true,
      });
      void recordSiteCacheHit(siteKey);
      const acceptKey = formatShortcutDisplay(settings.shortcuts.acceptSuggestion);
      const statusText = `${scopeTag}cached · ${cachedPlan.actions.length} ready${acceptKey !== 'not set' ? ` · ${acceptKey} to fill` : ''}`;
      recordLastContext({
        url: snap.url,
        scope,
        mode: 'suggest',
        status: statusText,
        tone: 'good',
        summary: formatAutofillPlanContext(cachedPlan),
        plan: cachedPlan,
      });
      sendStatus(statusText, 'good');
      return true;
    };

    const snapReply = (await deps.tell(tabId, {
      type: 'snapshot-page',
      scope,
    })) as SnapshotReply | null;
    if (snapReply?.ok) snapshot = snapReply.snapshot;
    else if (snapReply && !snapReply.ok) snapshotError = snapReply.error;

    // Inspect DOM-level safety signals (CAPTCHA widgets, password-only forms) BEFORE
    // checking site cache, taking any screenshot, or calling an external LLM.
    let snapSafety: ReturnType<typeof evaluatePageSafety> | null = null;
    if (snapshot) {
      snapSafety = evaluatePageSafety({
        url: snapshot.url || tab.url,
        title: snapshot.title || tab.title,
        pageText: snapshot.pageText,
        fields: snapshot.fields,
        hasCaptchaFrame: snapshot.hasCaptchaFrame,
        hasPasswordOnlyForm: snapshot.hasPasswordOnlyForm,
        blockedDomains: settings.blockedDomains,
      });
      if (!snapSafety.allowAutofill) {
        sendStatus(snapSafety.reason ?? 'protected page — autofill disabled here.', 'bad');
        return;
      }

      // 0-ms / 0-token deterministic local cache replay BEFORE taking a screenshot:
      // recurring forms finish instantly with 0 screenshots and 0 LLM calls.
      if (await trySiteCacheReplay(snapshot, snapSafety.allowSiteCache)) {
        return;
      }
      if (controller.signal.aborted) return;
    }

    if (
      snapshot &&
      snapshot.fields.length > 0 &&
      (snapshot.pageText?.length ?? 0) >= 40
    ) {
      domOnlyFast = true;
    } else {
      const captured = await deps.captureTab(tab, !snapshot, scope);
      if (controller.signal.aborted) return;
      if (captured?.ok) {
        if (!snapshot && captured.snapshot) {
          snapshot = captured.snapshot;
          snapSafety = null;
        }
        const somFields = !isFullPage && snapshot?.fields.length ? snapshot.fields : [];
        const rendered = await downscaleAndAnnotate(captured.dataUrl, somFields, {
          accent: settings.accent,
          includeClean: false,
        });
        imageBase64 = parseDataUrl(rendered.annotated ?? rendered.clean)?.base64 ?? null;
      }
    }

    if (controller.signal.aborted) return;
    if (!snapshot) {
      sendStatus(snapshotError ?? 'could not read this page — refresh the tab and try again.', 'bad');
      return;
    }

    // Re-check site safety when snapshot arrived via captureTab fallback.
    const pageDecision =
      snapSafety ??
      evaluatePageSafety({
        url: snapshot.url || tab.url,
        title: snapshot.title || tab.title,
        pageText: snapshot.pageText,
        fields: snapshot.fields,
        hasCaptchaFrame: snapshot.hasCaptchaFrame,
        hasPasswordOnlyForm: snapshot.hasPasswordOnlyForm,
        blockedDomains: settings.blockedDomains,
      });
    if (!pageDecision.allowAutofill) {
      sendStatus(pageDecision.reason ?? 'protected page — autofill disabled here.', 'bad');
      return;
    }

    if (!snapshot.fields.length) {
      sendStatus('no interactive fields or buttons on this page.', 'bad');
      return;
    }

    // Fallback cache check if snapshot came from captureTab instead of snapshot-page.
    if (await trySiteCacheReplay(snapshot, pageDecision.allowSiteCache)) {
      return;
    }
    if (controller.signal.aborted) return;

    const provider = settings.provider;
    const model = fastModelFor(settings.models, settings.fastModels, provider);

    const buildTurns = (useStructured: boolean): Turn[] => {
      const parts: Part[] = [];
      if (imageBase64) parts.push(imagePart(imageBase64, 'image/jpeg'));
      const baseInstruction = isFullPage
        ? useStructured
          ? STRUCTURED_AUTOFILL_FULL_PAGE_WITHOUT_NOTE
          : AUTOFILL_FULL_PAGE_WITHOUT_NOTE
        : useStructured
          ? STRUCTURED_AUTOFILL_WITHOUT_NOTE
          : AUTOFILL_WITHOUT_NOTE;
      parts.push(
        textPart(
          withFieldSnapshot(baseInstruction, snapshot, {
            includePageText: domOnlyFast || isFullPage,
            profile: activeProfile,
          }),
        ),
      );
      return [{ role: 'user', parts }];
    };

    const runAttempt = async (
      useStructured: boolean,
    ): Promise<{
      rawText: string;
      streamError: string | null;
      streamCode?: 'unavailable' | 'downloadable';
    }> => {
      const system = autofillPrompt({
        replyLanguage: settings.replyLanguage,
        includeAutofill: true,
        structuredJson: useStructured,
      });
      let rawText = '';
      let lastPreviewSig = '';
      let lastPreviewAt = 0;
      let streamError: string | null = null;
      let streamDone = false;
      let previewChain: Promise<unknown> = Promise.resolve();

      const requestPayload: Omit<Request, 'signal'> = {
        provider,
        model,
        apiKey: keyFor(keys, provider),
        ...(provider === 'custom' ? { baseUrl: settings.customBaseUrl } : {}),
        system,
        turns: buildTurns(useStructured),
        effort: 'low',
        maxTokens: isFullPage ? AUTOFILL_MAX_TOKENS_PAGE : AUTOFILL_MAX_TOKENS,
        ...(useStructured ? { jsonSchema: AUTOFILL_RESPONSE_SCHEMA } : {}),
      };

      if (provider === 'chrome-ai' && deps.proxyChromeAi) {
        const workerStatus = await checkChromeAiAvailability();
        if (workerStatus === 'unavailable') {
          const proxied = await deps.proxyChromeAi(requestPayload, controller.signal);
          if (controller.signal.aborted) return { rawText, streamError };
          if (proxied.ok) {
            return { rawText: proxied.text, streamError: null };
          }
          return {
            rawText: '',
            streamError: proxied.error,
            ...(proxied.code ? { streamCode: proxied.code } : {}),
          };
        }
      }

      const stream = runStream({
        ...requestPayload,
        signal: controller.signal,
      });

      for await (const event of stream) {
        if (controller.signal.aborted) return { rawText, streamError };
        if (event.type === 'text') {
          rawText += event.text;
          // stream suggestion borders onto the page live in suggest mode (serialized so
          // partial previews can never race ahead of the final focusFirst update).
          // only re-parse when an action object closes (`}` / `]`) or the throttle window elapses.
          if (settings.autofillMode !== 'auto') {
            const now = Date.now();
            const mayCompleteAction =
              event.text.includes('}') ||
              event.text.includes(']') ||
              now - lastPreviewAt >= PREVIEW_PARSE_INTERVAL_MS;
            if (mayCompleteAction) {
              lastPreviewAt = now;
              const partial = extractPartialAutofillPlan(rawText, snapshot, {
                allowRawJson: useStructured,
              });
              if (partial && partial.actions.length > 0) {
                const sig = partial.actions.map((a) => `${a.index}:${a.op}:${a.value ?? ''}`).join('|');
                if (sig !== lastPreviewSig) {
                  lastPreviewSig = sig;
                  const snapshotPartial = partial;
                  previewChain = previewChain
                    .then(() => {
                      if (streamDone || controller.signal.aborted) return;
                      return deps.tell(tabId, {
                        type: 'set-suggestions',
                        plan: snapshotPartial,
                        style,
                        focusFirst: false,
                      });
                    })
                    .catch(() => {});
                }
              }
            }
          }
        } else if (event.type === 'error') {
          streamError = event.message;
        }
      }
      streamDone = true;
      await previewChain;
      return { rawText, streamError };
    };

    // Only attempt strict JSON Schema structured outputs when the adapter enforces them;
    // Anthropic models outside CAPABILITIES lack `output_config.format`, so use classic <AUTOFILL>.
    const preferStructured = provider !== 'anthropic' || capabilitiesFor(model).effort;
    let usedStructured = preferStructured;
    let { rawText, streamError, streamCode } = await runAttempt(usedStructured);

    let extracted = extractAutofillPlan(rawText, snapshot, { allowRawJson: usedStructured });

    // Resilient fallback: if structured JSON mode failed with any non-auth/non-network error
    // OR returned malformed/unparseable output, fall back cleanly to classic <AUTOFILL> mode.
    const shouldRetryClassic =
      usedStructured &&
      !controller.signal.aborted &&
      ((!rawText.trim() && Boolean(streamError) && !isFatalProviderError(streamError!)) ||
        (Boolean(rawText.trim()) && (!extracted.plan || !extracted.plan.actions.length) && extracted.rejectedCount > 0));

    if (shouldRetryClassic) {
      usedStructured = false;
      ({ rawText, streamError, streamCode } = await runAttempt(false));
      extracted = extractAutofillPlan(rawText, snapshot, { allowRawJson: false });
    }

    if (controller.signal.aborted) return;
    if (streamError && !rawText.trim()) {
      const safeErr = redactSecrets(streamError, [keyFor(keys, provider)]);
      const isNeutralChromeAi =
        provider === 'chrome-ai' &&
        (streamCode === 'unavailable' ||
          streamCode === 'downloadable' ||
          isChromeAiUnavailableMessage(streamError) ||
          streamError === CHROME_AI_DOWNLOAD_MESSAGE);
      if (isNeutralChromeAi) {
        sendStatus(safeErr, 'info');
      } else {
        console.warn('[tabwhisker autofill]', safeErr);
        sendStatus(safeErr, 'bad');
      }
      return;
    }

    if (!extracted.plan || !extracted.plan.actions.length) {
      const safeErr = streamError ? redactSecrets(streamError, [keyFor(keys, provider)]) : null;
      sendStatus(safeErr ?? 'nothing to fill on this page.', 'bad');
      return;
    }

    if (settings.autofillMode === 'auto') {
      const result = (await deps.tell(tabId, {
        type: 'apply-autofill',
        plan: extracted.plan,
        useCdpFallback: settings.trustedInputCdp,
      })) as AutofillResult | null;

      if (!result) {
        sendStatus('could not fill page.', 'bad');
        return;
      }
      if (settings.siteCacheEnabled && pageDecision.allowSiteCache && result.appliedCount > 0) {
        const appliedSet = new Set(
          result.outcomes
            .filter((o) => o.status === 'applied' || o.status === 'applied-cdp')
            .map((o) => o.index),
        );
        const appliedActions = extracted.plan.actions.filter((a) => appliedSet.has(a.index));
        if (appliedActions.length > 0 && !result.verification?.validationErrors?.length) {
          void recordSitePlaybookLearning(
            snapshot,
            appliedActions,
            activeProfile,
            'default',
          );
        }
      }
      const undoHint =
        result.applyId && settings.shortcuts.undoAutofill
          ? ` · ${formatShortcutDisplay(settings.shortcuts.undoAutofill)} undo`
          : '';
      const hasValidationErr = Boolean(result.verification?.validationErrors?.length);
      const statusText = `${scopeTag}${summarizeAutofillResult(result)}${undoHint}`;
      const statusTone: 'good' | 'bad' = result.appliedCount > 0 && !hasValidationErr ? 'good' : 'bad';
      recordLastContext({
        url: snapshot.url,
        scope,
        mode: 'auto',
        status: statusText,
        tone: statusTone,
        summary: formatAutofillPlanContext(extracted.plan),
        plan: extracted.plan,
      });
      sendStatus(statusText, statusTone);
      return;
    }

    await deps.tell(tabId, {
      type: 'set-suggestions',
      plan: extracted.plan,
      style,
      focusFirst: isFullPage && extracted.plan.actions.length > 1 ? false : true,
    });
    const acceptKey = formatShortcutDisplay(settings.shortcuts.acceptSuggestion);
    const statusText = `${scopeTag}${extracted.plan.actions.length} ready${acceptKey !== 'not set' ? ` · ${acceptKey} to fill` : ''}`;
    recordLastContext({
      url: snapshot.url,
      scope,
      mode: 'suggest',
      status: statusText,
      tone: 'good',
      summary: formatAutofillPlanContext(extracted.plan),
      plan: extracted.plan,
    });
    sendStatus(statusText, 'good');
  } catch (error) {
    if (!controller.signal.aborted) {
      console.warn('[tabwhisker autofill]', error);
      sendStatus(error instanceof Error ? error.message.toLowerCase() : 'autofill failed.', 'bad');
    }
  } finally {
    if (activeRuns.get(tabId) === controller) activeRuns.delete(tabId);
  }
}
