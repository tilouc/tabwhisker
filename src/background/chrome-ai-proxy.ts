// Shared Chrome Built-in AI (`chrome-ai` / Gemini Nano) proxy helper.
// Chrome exposes `window.LanguageModel` in visible extension documents
// (`panel.html`) even when MV3 service workers lack direct `LanguageModel` access.
// Both the autonomous agent loop and headless autofill reuse this helper with
// proper AbortSignal propagation (`agent-llm-proxy-abort`).

import type { AgentLlmProxyReply, RuntimeMessage } from '~/shared/protocol';
import type { Request } from '~/shared/types';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function proxyChromeAiViaPanel(options: {
  tabId: number;
  request: Omit<Request, 'signal'>;
  signal: AbortSignal;
  openWindow(tab: chrome.tabs.Tab): Promise<unknown>;
}): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const { tabId, request, signal, openWindow } = options;
  if (signal.aborted) return { ok: false, error: 'aborted' };

  const onAbort = (): void => {
    chrome.runtime
      .sendMessage({ type: 'agent-llm-proxy-abort', tabId } satisfies RuntimeMessage)
      .catch(() => {});
  };
  signal.addEventListener('abort', onAbort, { once: true });

  const deadline = Date.now() + 4_500;
  let lastError = 'chrome built-in ai (gemini nano) window proxy unavailable.';

  try {
    while (Date.now() < deadline && !signal.aborted) {
      const targetTab = await chrome.tabs.get(tabId).catch(() => null);
      if (targetTab) {
        await openWindow(targetTab).catch(() => {});
      }
      if (signal.aborted) return { ok: false, error: 'aborted' };
      try {
        const reply = (await chrome.runtime.sendMessage({
          type: 'agent-llm-proxy',
          tabId,
          request,
        } satisfies RuntimeMessage)) as AgentLlmProxyReply | undefined;
        if (reply?.ok) return { ok: true, text: reply.text };
        if (reply && !reply.ok) return { ok: false, error: reply.error };
      } catch (err) {
        lastError = err instanceof Error ? err.message : lastError;
      }
      await delay(250);
    }

    return signal.aborted ? { ok: false, error: 'aborted' } : { ok: false, error: lastError };
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}
