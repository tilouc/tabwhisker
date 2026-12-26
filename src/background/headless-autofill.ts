// direct headless page autofill executed inside the service worker.
//
// `runHeadlessAutofill` ALWAYS runs the local cross-site memory only — it never
// calls an AI by itself, even when an API key is configured. AI fills run only
// when the user explicitly triggers `runAiFillRemaining` (`fill the rest with ai`).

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
  type AutofillScope,
  type DomSnapshot,
} from '~/shared/autofill';
import { t } from '~/shared/i18n';
import { downscaleAndAnnotate, parseDataUrl } from '~/shared/image';
import {
  buildMemoryPlan,
  loadMemory,
  loadTabFilledValues,
  redactSnapshotForAi,
  stripMemoryMatchedFields,
  topLevelDomain,
} from '~/shared/memory';
import {
  LAST_AUTOFILL_CONTEXT_KEY,
  type CaptureReply,
  type LastAutofillContext,
  type RuntimeMessage,
  type SnapshotReply,
  type SuggestionStyle,
} from '~/shared/protocol';
import {
  aiNotesText,
  DEFAULT_OVERLAY_OPACITY,
  loadKeys,
  loadSettings,
  type Settings,
} from '~/shared/settings';
import { formatShortcutDisplay } from '~/shared/shortcuts';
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

const AUTOFILL_MAX_TOKENS = 4096;
const AUTOFILL_MAX_TOKENS_PAGE = 8192;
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

export function formatReadyStatus(
  lang: Settings['uiLanguage'],
  readyCount: number,
  unknownCount: number,
): string {
  if (readyCount <= 0) {
    return t(lang, 'memory.nothingFound');
  }
  if (unknownCount > 0) {
    return t(lang, readyCount === 1 ? 'memory.readyOneUnknown' : 'memory.readyUnknown', {
      count: readyCount,
      unknown: unknownCount,
    });
  }
  return t(lang, readyCount === 1 ? 'memory.readyOne' : 'memory.ready', { count: readyCount });
}

/**
 * Shortcut / context-menu fill entry point.
 * Always runs local memory only — zero AI calls, zero screenshots, zero settings redirects.
 */
export async function runHeadlessAutofill(
  tab: chrome.tabs.Tab,
  deps: HeadlessDeps,
  scope: AutofillScope = 'viewport',
): Promise<void> {
  if (tab.id === undefined) return;
  const tabId = tab.id;

  activeRuns.get(tabId)?.abort();
  const controller = new AbortController();
  activeRuns.set(tabId, controller);

  const [settings, memory] = await Promise.all([loadSettings(), loadMemory()]);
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
    if (settings.autofillMode === 'off') {
      sendStatus(t(settings.uiLanguage, 'settings.modeHint.off'), 'info');
      return;
    }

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

    const snapReply = (await deps.tell(tabId, {
      type: 'snapshot-page',
      scope,
    })) as SnapshotReply | null;
    if (!snapReply?.ok) {
      sendStatus(snapReply?.error ?? 'could not read this page — refresh the tab and try again.', 'bad');
      return;
    }

    const snapshot = snapReply.snapshot;
    if (controller.signal.aborted) return;

    const pageDecision = evaluatePageSafety({
      url: tab.url || snapshot.url,
      title: tab.title || snapshot.title,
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

    const domain = topLevelDomain(tab.url || snapshot.url);
    const memoryResult = buildMemoryPlan(snapshot, memory, {
      topLevelDomain: domain,
      allowMemory: pageDecision.allowSiteCache,
    });

    if (memoryResult.readyCount === 0 || !memoryResult.plan) {
      const statusText = t(settings.uiLanguage, 'memory.nothingFound');
      recordLastContext({
        url: tab.url || snapshot.url,
        scope,
        mode: 'suggest',
        status: statusText,
        tone: 'info',
        summary: '',
        plan: null,
        readyCount: 0,
        unknownCount: memoryResult.unknownCount,
        unknownFieldIndices: memoryResult.unknownFieldIndices,
      });
      sendStatus(statusText, 'info');
      return;
    }

    const style = styleFromSettings(settings);
    const isFullPage = scope === 'page';
    await deps.tell(tabId, {
      type: 'set-suggestions',
      plan: memoryResult.plan,
      style,
      focusFirst: isFullPage && memoryResult.plan.actions.length > 1 ? false : true,
      source: 'memory',
    });

    const baseStatus = formatReadyStatus(
      settings.uiLanguage,
      memoryResult.readyCount,
      memoryResult.unknownCount,
    );
    const acceptKey = formatShortcutDisplay(settings.shortcuts.acceptSuggestion);
    const statusText = acceptKey !== 'not set' ? `${baseStatus} · ${acceptKey}` : baseStatus;

    recordLastContext({
      url: tab.url || snapshot.url,
      scope,
      mode: 'suggest',
      status: baseStatus,
      tone: 'good',
      summary: formatAutofillPlanContext(memoryResult.plan),
      plan: memoryResult.plan,
      readyCount: memoryResult.readyCount,
      unknownCount: memoryResult.unknownCount,
      unknownFieldIndices: memoryResult.unknownFieldIndices,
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

/**
 * Explicit AI fill for remaining unmatched empty fields (`fill the rest with ai`).
 * Never sends memory rows or memory-filled values, and never takes an automatic
 * screenshot while memory-filled values are on the page.
 */
export async function runAiFillRemaining(
  tab: chrome.tabs.Tab,
  deps: HeadlessDeps,
  scope: AutofillScope = 'page',
): Promise<void> {
  if (tab.id === undefined) return;
  const tabId = tab.id;

  activeRuns.get(tabId)?.abort();
  const controller = new AbortController();
  activeRuns.set(tabId, controller);

  const [settings, keys, memory, filled] = await Promise.all([
    loadSettings(),
    loadKeys(),
    loadMemory(),
    loadTabFilledValues(tabId),
  ]);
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
      sendStatus('no api key configured.', 'info');
      return;
    }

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
      sendStatus('cannot run on this page (chrome:// or restricted page).', 'bad');
      return;
    }
    if (controller.signal.aborted) return;

    const isFullPage = scope === 'page';
    const style = styleFromSettings(settings);
    const notesForAi = aiNotesText(settings);
    const hasMemoryFilledValues = filled.memory.length > 0;
    sendStatus(isFullPage ? 'reading full page…' : 'reading visible fields…', 'busy');

    let snapshot: DomSnapshot | null = null;
    let snapshotError: string | null = null;
    let imageBase64: string | null = null;

    const snapReply = (await deps.tell(tabId, {
      type: 'snapshot-page',
      scope,
    })) as SnapshotReply | null;
    if (snapReply?.ok) snapshot = snapReply.snapshot;
    else if (snapReply && !snapReply.ok) snapshotError = snapReply.error;

    if (!snapshot) {
      // Never take an automatic screenshot while memory-filled values are on the page.
      if (hasMemoryFilledValues) {
        sendStatus(snapshotError ?? 'could not read remaining fields without taking a screenshot.', 'info');
        return;
      }
      const captured = await deps.captureTab(tab, true, scope);
      if (controller.signal.aborted) return;
      if (captured?.ok) {
        snapshot = captured.snapshot ?? null;
        if (snapshot) {
          const somFields = !isFullPage && snapshot.fields.length ? snapshot.fields : [];
          const rendered = await downscaleAndAnnotate(captured.dataUrl, somFields, {
            accent: settings.accent,
            includeClean: false,
          });
          imageBase64 = parseDataUrl(rendered.annotated ?? rendered.clean)?.base64 ?? null;
        }
      }
    }

    if (controller.signal.aborted) return;
    if (!snapshot) {
      sendStatus(snapshotError ?? 'could not read this page — refresh the tab and try again.', 'bad');
      return;
    }

    const pageDecision = evaluatePageSafety({
      url: tab.url || snapshot.url,
      title: tab.title || snapshot.title,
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

    // Remove fields matched by memory, then redact memory-filled values & emails/phones/addresses/long answers.
    const domain = topLevelDomain(tab.url || snapshot.url);
    const unmatchedSnapshot = stripMemoryMatchedFields(snapshot, memory, {
      topLevelDomain: domain,
      allowMemory: pageDecision.allowSiteCache,
    });
    const safeSnapshot = redactSnapshotForAi(unmatchedSnapshot, memory, filled);
    const domOnlyFast =
      safeSnapshot.fields.length > 0 && (safeSnapshot.pageText?.length ?? 0) >= 40;

    // Never take an automatic screenshot when memory-filled values are on the page.
    if (!domOnlyFast && !imageBase64 && !hasMemoryFilledValues) {
      const captured = await deps.captureTab(tab, false, scope);
      if (controller.signal.aborted) return;
      if (captured?.ok) {
        const somFields = !isFullPage && safeSnapshot.fields.length ? safeSnapshot.fields : [];
        const rendered = await downscaleAndAnnotate(captured.dataUrl, somFields, {
          accent: settings.accent,
          includeClean: false,
        });
        imageBase64 = parseDataUrl(rendered.annotated ?? rendered.clean)?.base64 ?? null;
      }
    }

    if (!safeSnapshot.fields.length) {
      sendStatus(t(settings.uiLanguage, 'memory.nothingFound'), 'info');
      return;
    }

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
          withFieldSnapshot(baseInstruction, safeSnapshot, {
            includePageText: true,
            profile: notesForAi,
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
          if (proxied.ok) return { rawText: proxied.text, streamError: null };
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
          const now = Date.now();
          const mayCompleteAction =
            event.text.includes('}') ||
            event.text.includes(']') ||
            now - lastPreviewAt >= PREVIEW_PARSE_INTERVAL_MS;
          if (mayCompleteAction) {
            lastPreviewAt = now;
            const partial = extractPartialAutofillPlan(rawText, safeSnapshot, {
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
                      source: 'ai',
                    });
                  })
                  .catch(() => {});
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

    const preferStructured = provider !== 'anthropic' || capabilitiesFor(model).effort;
    let usedStructured = preferStructured;
    let { rawText, streamError, streamCode } = await runAttempt(usedStructured);
    let extracted = extractAutofillPlan(rawText, safeSnapshot, { allowRawJson: usedStructured });

    const shouldRetryClassic =
      usedStructured &&
      !controller.signal.aborted &&
      ((!rawText.trim() && Boolean(streamError) && !isFatalProviderError(streamError!)) ||
        (Boolean(rawText.trim()) && (!extracted.plan || !extracted.plan.actions.length) && extracted.rejectedCount > 0));

    if (shouldRetryClassic) {
      usedStructured = false;
      ({ rawText, streamError, streamCode } = await runAttempt(false));
      extracted = extractAutofillPlan(rawText, safeSnapshot, { allowRawJson: false });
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
      sendStatus(safeErr, isNeutralChromeAi ? 'info' : 'bad');
      return;
    }

    if (!extracted.plan || !extracted.plan.actions.length) {
      const safeErr = streamError ? redactSecrets(streamError, [keyFor(keys, provider)]) : null;
      sendStatus(safeErr ?? 'nothing to fill on this page.', 'info');
      return;
    }

    await deps.tell(tabId, {
      type: 'set-suggestions',
      plan: extracted.plan,
      style,
      focusFirst: isFullPage && extracted.plan.actions.length > 1 ? false : true,
      source: 'ai',
    });
    const baseStatus = formatReadyStatus(settings.uiLanguage, extracted.plan.actions.length, 0);
    const acceptKey = formatShortcutDisplay(settings.shortcuts.acceptSuggestion);
    const statusText = acceptKey !== 'not set' ? `${baseStatus} · ${acceptKey}` : baseStatus;
    recordLastContext({
      url: tab.url || safeSnapshot.url,
      scope,
      mode: 'suggest',
      status: baseStatus,
      tone: 'good',
      summary: formatAutofillPlanContext(extracted.plan),
      plan: extracted.plan,
      readyCount: extracted.plan.actions.length,
      unknownCount: 0,
      unknownFieldIndices: [],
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
