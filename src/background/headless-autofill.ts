// direct headless page autofill executed inside the service worker so the user
// can press the autofill shortcut on any page without ever opening the floating
// tabwhisker window.

import { hasKey, keyFor, modelFor } from '~/llm/models';
import {
  AUTOFILL_WITHOUT_NOTE,
  autofillPrompt,
  withFieldSnapshot,
} from '~/llm/prompts';
import { MAX_TOKENS, runStream } from '~/llm/stream';
import {
  extractAutofillPlan,
  extractPartialAutofillPlan,
  summarizeAutofillResult,
  type AutofillResult,
  type DomSnapshot,
} from '~/shared/autofill';
import { downscale, parseDataUrl } from '~/shared/image';
import type {
  CaptureReply,
  RuntimeMessage,
  SnapshotReply,
  SuggestionStyle,
} from '~/shared/protocol';
import { loadKeys, loadSettings, type Settings } from '~/shared/settings';
import { formatShortcutDisplay } from '~/shared/shortcuts';
import { imagePart, textPart, type Part, type Turn } from '~/shared/types';

export interface HeadlessDeps {
  ensureInjected(tab: chrome.tabs.Tab): Promise<boolean>;
  tell(tabId: number, message: RuntimeMessage): Promise<unknown>;
  captureTab(tab: chrome.tabs.Tab, includeSnapshot?: boolean): Promise<CaptureReply>;
  openWindow(): Promise<boolean>;
}

const activeRuns = new Map<number, AbortController>();

function styleFromSettings(settings: Settings): SuggestionStyle {
  return {
    overlayOpacity: settings.autofillOverlayOpacity,
    tabToAccept: settings.autofillTabToAccept,
    accent: settings.accent,
    useCdpFallback: settings.trustedInputCdp,
    acceptShortcut: settings.shortcuts.acceptSuggestion,
    dismissShortcut: settings.shortcuts.dismissSuggestion,
  };
}

export async function runHeadlessAutofill(
  tab: chrome.tabs.Tab,
  deps: HeadlessDeps,
): Promise<void> {
  if (tab.id === undefined) return;
  const tabId = tab.id;

  // cancel any prior in-flight headless autofill on the same tab.
  activeRuns.get(tabId)?.abort();
  const controller = new AbortController();
  activeRuns.set(tabId, controller);

  const [settings, keys] = await Promise.all([loadSettings(), loadKeys()]);
  const sendStatus = (text: string, tone: 'busy' | 'good' | 'bad') => {
    void deps.tell(tabId, {
      type: 'autofill-status',
      text,
      tone,
      overlayOpacity: settings.autofillOverlayOpacity,
      accent: settings.accent,
    });
  };

  try {
    if (!hasKey(keys, settings.provider)) {
      await deps.openWindow();
      return;
    }

    if (!(await deps.ensureInjected(tab))) return;
    if (controller.signal.aborted) return;

    sendStatus('reading fields…', 'busy');

    let snapshot: DomSnapshot | null = null;
    let imageBase64: string | null = null;
    let domOnlyFast = false;

    const snapReply = (await deps.tell(tabId, { type: 'snapshot-page' })) as SnapshotReply | null;
    if (snapReply?.ok) snapshot = snapReply.snapshot;

    if (
      settings.autofillFastMode &&
      snapshot &&
      snapshot.fields.length > 0 &&
      (snapshot.pageText?.length ?? 0) >= 40
    ) {
      domOnlyFast = true;
    } else {
      const captured = await deps.captureTab(tab, !snapshot);
      if (controller.signal.aborted) return;
      if (captured.ok) {
        if (!snapshot && captured.snapshot) snapshot = captured.snapshot;
        const shrunk = await downscale(captured.dataUrl);
        imageBase64 = parseDataUrl(shrunk)?.base64 ?? null;
      }
    }

    if (controller.signal.aborted) return;
    if (!snapshot || !snapshot.fields.length) {
      sendStatus('no fillable fields on this page.', 'bad');
      return;
    }

    const parts: Part[] = [];
    if (imageBase64) parts.push(imagePart(imageBase64, 'image/jpeg'));
    parts.push(
      textPart(
        withFieldSnapshot(AUTOFILL_WITHOUT_NOTE, snapshot, {
          includePageText: domOnlyFast,
          profile: settings.autofillProfile,
        }),
      ),
    );

    const turns: Turn[] = [{ role: 'user', parts }];
    const system = autofillPrompt({
      replyLanguage: settings.replyLanguage,
      codeLanguage: settings.codeLanguage,
      includeAutofill: true,
    });

    const style = styleFromSettings(settings);
    const provider = settings.provider;
    const model = modelFor(settings.models, provider);
    let rawText = '';
    let lastPreviewSig = '';
    let streamError: string | null = null;

    const stream = runStream({
      provider,
      model,
      apiKey: keyFor(keys, provider),
      system,
      turns,
      effort: settings.autofillFastMode ? 'low' : settings.effort,
      maxTokens: MAX_TOKENS,
      signal: controller.signal,
    });

    for await (const event of stream) {
      if (controller.signal.aborted) return;
      if (event.type === 'text') {
        rawText += event.text;
        // stream suggestion borders onto the page live in suggest mode.
        if (settings.autofillMode !== 'auto') {
          const partial = extractPartialAutofillPlan(rawText, snapshot);
          if (partial && partial.actions.length > 0) {
            const sig = partial.actions.map((a) => `${a.index}:${a.op}:${a.value ?? ''}`).join('|');
            if (sig !== lastPreviewSig) {
              lastPreviewSig = sig;
              void deps.tell(tabId, {
                type: 'set-suggestions',
                plan: partial,
                style,
                focusFirst: false,
              });
            }
          }
        }
      } else if (event.type === 'error') {
        streamError = event.message;
      }
    }

    if (controller.signal.aborted) return;
    if (streamError && !rawText.trim()) {
      console.warn('[tabwhisker autofill]', streamError);
      sendStatus(streamError, 'bad');
      return;
    }

    const extracted = extractAutofillPlan(rawText, snapshot);
    if (!extracted.plan || !extracted.plan.actions.length) {
      sendStatus(streamError ?? 'nothing to fill on this page.', 'bad');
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
      const undoHint = settings.shortcuts.undoAutofill
        ? ` · ${formatShortcutDisplay(settings.shortcuts.undoAutofill)} undo`
        : '';
      sendStatus(`${summarizeAutofillResult(result)}${undoHint}`, result.appliedCount > 0 ? 'good' : 'bad');
      return;
    }

    await deps.tell(tabId, {
      type: 'set-suggestions',
      plan: extracted.plan,
      style,
      focusFirst: settings.autofillTabToAccept,
    });
    const acceptKey = formatShortcutDisplay(settings.shortcuts.acceptSuggestion);
    sendStatus(
      `${extracted.plan.actions.length} ready${settings.autofillTabToAccept && acceptKey !== 'not set' ? ` · ${acceptKey} to fill` : ''}`,
      'good',
    );
  } catch (error) {
    if (!controller.signal.aborted) {
      console.warn('[tabwhisker autofill]', error);
      sendStatus(error instanceof Error ? error.message.toLowerCase() : 'autofill failed.', 'bad');
    }
  } finally {
    if (activeRuns.get(tabId) === controller) activeRuns.delete(tabId);
  }
}
