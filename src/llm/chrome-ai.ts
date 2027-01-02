// Chrome Built-in AI (Gemini Nano on-device) adapter.
// supports Chrome's Prompt API (`LanguageModel`) and legacy `ai.*` aliases —
// zero API key, local on-device execution.

import type { Request, StreamEvent } from '~/shared/types';

export type ChromeAiStatus = 'available' | 'downloadable' | 'downloading' | 'unavailable';

export interface ChromeAiDownloadProgress {
  loaded: number;
  total: number;
  percent: number;
}

type PromptInput = string;

interface DownloadMonitorTarget {
  addEventListener?(
    type: string,
    listener: (event: { loaded?: number; total?: number }) => void,
  ): void;
}

interface PromptSession {
  promptStreaming(
    input: PromptInput,
    options?: { responseConstraint?: Record<string, unknown>; signal?: AbortSignal },
  ): AsyncIterable<string> | ReadableStream<string>;
  prompt?(
    input: PromptInput,
    options?: { responseConstraint?: Record<string, unknown>; signal?: AbortSignal },
  ): Promise<string>;
  destroy?(): void;
}

interface LanguageModelGlobal {
  availability?(options?: Record<string, unknown>): Promise<string>;
  capabilities?(): Promise<{ available?: string }>;
  create(options?: Record<string, unknown>): Promise<PromptSession>;
}

type AiHost = typeof globalThis & {
  LanguageModel?: LanguageModelGlobal;
  ai?: {
    languageModel?: LanguageModelGlobal;
  };
};

function getLanguageModelApi(): LanguageModelGlobal | null {
  const host = globalThis as AiHost;
  return host.LanguageModel ?? host.ai?.languageModel ?? null;
}

function normalizeAvailability(raw: string | undefined): ChromeAiStatus {
  const value = (raw ?? '').trim().toLowerCase();
  if (value === 'available' || value === 'readily') return 'available';
  if (value === 'downloadable' || value === 'after-download') return 'downloadable';
  if (value === 'downloading') return 'downloading';
  return 'unavailable';
}

function attachDownloadMonitor(
  createOptions: Record<string, unknown>,
  onProgress?: (progress: ChromeAiDownloadProgress) => void,
): void {
  if (!onProgress) return;
  createOptions.monitor = (target: DownloadMonitorTarget) => {
    target?.addEventListener?.('downloadprogress', (event) => {
      const total = typeof event?.total === 'number' && event.total > 0 ? event.total : 1;
      const loaded = typeof event?.loaded === 'number' && event.loaded >= 0 ? event.loaded : 0;
      const ratio = Math.min(1, Math.max(0, loaded / total));
      onProgress({ loaded, total, percent: Math.round(ratio * 100) });
    });
  };
}

export async function checkChromeAiAvailability(): Promise<ChromeAiStatus> {
  const api = getLanguageModelApi();
  if (!api) return 'unavailable';
  try {
    if (typeof api.availability === 'function') {
      return normalizeAvailability(await api.availability());
    }
    if (typeof api.capabilities === 'function') {
      const caps = await api.capabilities();
      return normalizeAvailability(caps?.available);
    }
  } catch {
    return 'unavailable';
  }
  return 'unavailable';
}

function flattenTurnsForPrompt(request: Request): {
  initialPrompts: { role: 'system' | 'user' | 'assistant'; content: string }[];
  lastPrompt: string;
} {
  const initialPrompts: { role: 'system' | 'user' | 'assistant'; content: string }[] = [];
  if (request.system.trim()) {
    initialPrompts.push({ role: 'system', content: request.system.trim() });
  }

  const textOf = (parts: Request['turns'][number]['parts']): string =>
    parts
      .map((part) => part.text)
      .join('\n\n')
      .trim();

  const priorTurns = request.turns.slice(0, -1);
  for (const turn of priorTurns) {
    const content = textOf(turn.parts);
    if (content) initialPrompts.push({ role: turn.role, content });
  }

  const finalTurn = request.turns[request.turns.length - 1];
  const lastPrompt = finalTurn ? textOf(finalTurn.parts) : '';
  return { initialPrompts, lastPrompt };
}

async function* iterateStreamChunks(
  stream: AsyncIterable<string> | ReadableStream<string>,
): AsyncGenerator<string> {
  if (Symbol.asyncIterator in stream) {
    for await (const chunk of stream) {
      if (typeof chunk === 'string') yield chunk;
    }
    return;
  }
  const reader = (stream as ReadableStream<string>).getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (typeof value === 'string') yield value;
    }
  } finally {
    reader.releaseLock();
  }
}

export const CHROME_AI_UNAVAILABLE_MESSAGE = "chrome's ai is unavailable here.";

export const CHROME_AI_DOWNLOAD_MESSAGE = 'chrome needs to download its ai once.';

export function isChromeAiUnavailableMessage(message: string): boolean {
  const lower = message.trim().toLowerCase();
  return lower === CHROME_AI_UNAVAILABLE_MESSAGE || /unavailable/i.test(lower);
}

function isNotAllowedError(err: unknown): boolean {
  if (!err) return false;
  const name = err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : String(err);
  return name === 'NotAllowedError' || /NotAllowedError|user activation|user gesture/i.test(msg);
}

function normalizeCreateError(err: unknown): Error {
  if (isNotAllowedError(err)) return new Error(CHROME_AI_DOWNLOAD_MESSAGE);
  return err instanceof Error ? err : new Error(String(err));
}

function truncatePromptContent(content: string, maxChars: number): string {
  return content.length > maxChars ? content.slice(-maxChars) : content;
}

async function createSessionWithFallback(
  api: LanguageModelGlobal,
  request: Request,
): Promise<{ session: PromptSession; lastPrompt: PromptInput }> {
  const { initialPrompts, lastPrompt } = flattenTurnsForPrompt(request);
  const createOptions: Record<string, unknown> = {};
  if (initialPrompts.length) {
    createOptions.initialPrompts = initialPrompts;
  } else if (request.system.trim()) {
    createOptions.systemPrompt = request.system.trim();
  }
  if (request.signal) createOptions.signal = request.signal;

  try {
    const session = await api.create(createOptions);
    return { session, lastPrompt };
  } catch (err) {
    if (isNotAllowedError(err)) throw normalizeCreateError(err);
    if (initialPrompts.length > 2) {
      const sysEntry = initialPrompts[0]?.role === 'system' ? [initialPrompts[0]] : [];
      const nonSys = sysEntry.length ? initialPrompts.slice(1) : initialPrompts;
      const trimmedHistory = [
        ...sysEntry.map((e) => ({ ...e, content: truncatePromptContent(e.content, 2400) as string })),
        ...nonSys.slice(-2).map((e) => ({
          ...e,
          content: truncatePromptContent(e.content, 2400) as string,
        })),
      ];
      try {
        const trimmedOptions: Record<string, unknown> = { initialPrompts: trimmedHistory };
        if (request.signal) trimmedOptions.signal = request.signal;
        const session = await api.create(trimmedOptions);
        return {
          session,
          lastPrompt: lastPrompt.length > 4500 ? lastPrompt.slice(-4500) : lastPrompt,
        };
      } catch (trimmedErr) {
        if (isNotAllowedError(trimmedErr)) throw normalizeCreateError(trimmedErr);
      }
    }

    if (!initialPrompts.length) throw normalizeCreateError(err);
    const fallbackOptions: Record<string, unknown> = {};
    if (request.system.trim()) fallbackOptions.systemPrompt = request.system.trim().slice(0, 2400);
    if (request.signal) fallbackOptions.signal = request.signal;
    try {
      const session = await api.create(fallbackOptions);
      return {
        session,
        lastPrompt: lastPrompt.length > 4500 ? lastPrompt.slice(-4500) : lastPrompt,
      };
    } catch (fallbackErr) {
      throw normalizeCreateError(fallbackErr);
    }
  }
}

export async function* streamChromeAi(request: Request): AsyncGenerator<StreamEvent> {
  const api = getLanguageModelApi();
  const status = await checkChromeAiAvailability();
  if (!api || status === 'unavailable') {
    yield { type: 'error', message: CHROME_AI_UNAVAILABLE_MESSAGE };
    return;
  }

  let useConstraint = Boolean(request.jsonSchema?.schema);
  const { session, lastPrompt } = await createSessionWithFallback(api, request);
  try {
    while (true) {
      const promptOptions: { responseConstraint?: Record<string, unknown>; signal?: AbortSignal } = {};
      if (useConstraint && request.jsonSchema?.schema) {
        promptOptions.responseConstraint = request.jsonSchema.schema;
      }
      if (request.signal) promptOptions.signal = request.signal;

      let accumulated = '';
      let emittedAny = false;
      try {
        const rawStream = session.promptStreaming(lastPrompt, promptOptions);
        for await (const chunk of iterateStreamChunks(rawStream)) {
          if (!chunk) continue;
          if (accumulated && chunk.startsWith(accumulated)) {
            const delta = chunk.slice(accumulated.length);
            accumulated = chunk;
            if (delta) {
              emittedAny = true;
              yield { type: 'text', text: delta };
            }
          } else {
            accumulated += chunk;
            emittedAny = true;
            yield { type: 'text', text: chunk };
          }
        }
        yield { type: 'done', stopReason: 'stop' };
        return;
      } catch (err) {
        if (emittedAny || request.signal?.aborted) throw normalizeCreateError(err);
        if (useConstraint) {
          useConstraint = false;
          continue;
        }
        throw normalizeCreateError(err);
      }
    }
  } finally {
    session.destroy?.();
  }
}

export async function verifyChromeAi(
  signal?: AbortSignal,
  onProgress?: (progress: ChromeAiDownloadProgress) => void,
): Promise<ChromeAiStatus> {
  const api = getLanguageModelApi();
  const status = await checkChromeAiAvailability();
  if (!api || status === 'unavailable') {
    throw new Error(CHROME_AI_UNAVAILABLE_MESSAGE);
  }
  if ((status === 'downloadable' || status === 'downloading') && onProgress) {
    const createOptions: Record<string, unknown> = {};
    if (signal) createOptions.signal = signal;
    attachDownloadMonitor(createOptions, onProgress);
    try {
      const session = await api.create(createOptions);
      session.destroy?.();
      return await checkChromeAiAvailability();
    } catch (err) {
      throw normalizeCreateError(err);
    }
  }
  return status;
}
