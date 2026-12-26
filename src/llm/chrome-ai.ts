// Chrome Built-in AI (Gemini Nano on-device) adapter.
// supports Chrome's Prompt API (`LanguageModel`), `Rewriter`, `Summarizer`,
// and legacy `ai.*` aliases — zero API key, local on-device execution.

import type { Request, StreamEvent } from '~/shared/types';

export type ChromeAiStatus = 'available' | 'downloadable' | 'downloading' | 'unavailable';

export interface ChromeAiDownloadProgress {
  loaded: number;
  total: number;
  percent: number;
}

type PromptContentPart = { type: 'text'; value: string } | { type: 'image'; value: Blob };
type PromptInput =
  | string
  | { role: 'user' | 'assistant'; content: string | PromptContentPart[] }[];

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

interface RewriterSession {
  rewrite(input: string, options?: { context?: string; signal?: AbortSignal }): Promise<string>;
  destroy?(): void;
}

interface RewriterGlobal {
  availability?(options?: Record<string, unknown>): Promise<string>;
  create(options?: Record<string, unknown>): Promise<RewriterSession>;
}

interface SummarizerSession {
  summarize(input: string, options?: { context?: string; signal?: AbortSignal }): Promise<string>;
  destroy?(): void;
}

interface SummarizerGlobal {
  availability?(options?: Record<string, unknown>): Promise<string>;
  create(options?: Record<string, unknown>): Promise<SummarizerSession>;
}

type AiHost = typeof globalThis & {
  LanguageModel?: LanguageModelGlobal;
  Rewriter?: RewriterGlobal;
  Summarizer?: SummarizerGlobal;
  ai?: {
    languageModel?: LanguageModelGlobal;
    rewriter?: RewriterGlobal;
    summarizer?: SummarizerGlobal;
  };
};

function getLanguageModelApi(): LanguageModelGlobal | null {
  const host = globalThis as AiHost;
  return host.LanguageModel ?? host.ai?.languageModel ?? null;
}

function getRewriterApi(): RewriterGlobal | null {
  const host = globalThis as AiHost;
  return host.Rewriter ?? host.ai?.rewriter ?? null;
}

function getSummarizerApi(): SummarizerGlobal | null {
  const host = globalThis as AiHost;
  return host.Summarizer ?? host.ai?.summarizer ?? null;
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

export async function tryChromeRewriter(
  text: string,
  instruction: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const api = getRewriterApi();
  if (!api || !text.trim()) return null;
  try {
    const status =
      typeof api.availability === 'function'
        ? normalizeAvailability(await api.availability())
        : 'unavailable';
    if (status !== 'available') return null;

    const session = await api.create({
      sharedContext: instruction.trim() || 'Improve clarity, grammar, and conciseness.',
      ...(signal ? { signal } : {}),
    });
    try {
      const result = await session.rewrite(text, {
        context: instruction.trim() || undefined,
        ...(signal ? { signal } : {}),
      });
      return result.trim() || null;
    } finally {
      session.destroy?.();
    }
  } catch {
    return null;
  }
}

export async function tryChromeSummarizer(
  text: string,
  options?: {
    type?: 'key-points' | 'tldr' | 'teaser' | 'headline';
    length?: 'short' | 'medium' | 'long';
    format?: 'markdown' | 'plain-text';
    context?: string;
    signal?: AbortSignal;
  },
): Promise<string | null> {
  const api = getSummarizerApi();
  const clean = text.trim();
  if (!api || !clean) return null;
  try {
    const status =
      typeof api.availability === 'function'
        ? normalizeAvailability(await api.availability())
        : 'unavailable';
    if (status !== 'available') return null;

    const session = await api.create({
      type: options?.type ?? 'key-points',
      format: options?.format ?? 'markdown',
      length: options?.length ?? 'medium',
      ...(options?.signal ? { signal: options.signal } : {}),
    });
    try {
      const result = await session.summarize(clean.slice(0, 24_000), {
        ...(options?.context ? { context: options.context } : {}),
        ...(options?.signal ? { signal: options.signal } : {}),
      });
      return result.trim() || null;
    } finally {
      session.destroy?.();
    }
  } catch {
    return null;
  }
}

function base64ToBlob(base64: string, mediaType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mediaType });
}

function requestHasImages(request: Request): boolean {
  return request.turns.some((turn) => turn.parts.some((part) => part.kind === 'image'));
}

function buildMultimodalPrompt(request: Request): {
  initialPrompts: { role: 'system' | 'user' | 'assistant'; content: string | PromptContentPart[] }[];
  lastPrompt: { role: 'user' | 'assistant'; content: PromptContentPart[] }[];
} {
  const initialPrompts: {
    role: 'system' | 'user' | 'assistant';
    content: string | PromptContentPart[];
  }[] = [];
  if (request.system.trim()) {
    initialPrompts.push({ role: 'system', content: request.system.trim() });
  }

  const toParts = (parts: Request['turns'][number]['parts']): PromptContentPart[] => {
    const out: PromptContentPart[] = [];
    for (const part of parts) {
      if (part.kind === 'text') {
        if (part.text.trim()) out.push({ type: 'text', value: part.text });
      } else {
        out.push({ type: 'image', value: base64ToBlob(part.base64, part.mediaType) });
      }
    }
    return out;
  };

  for (const turn of request.turns.slice(0, -1)) {
    const content = toParts(turn.parts);
    if (content.length) initialPrompts.push({ role: turn.role, content });
  }

  const finalTurn = request.turns[request.turns.length - 1];
  const lastParts = finalTurn ? toParts(finalTurn.parts) : [];
  const lastPrompt = lastParts.length
    ? [{ role: finalTurn!.role, content: lastParts }]
    : [{ role: 'user' as const, content: [{ type: 'text' as const, value: '' }] }];

  return { initialPrompts, lastPrompt };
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
      .map((part) => (part.kind === 'text' ? part.text : '[screenshot attached]'))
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

const UNAVAILABLE_MESSAGE =
  'chrome built-in ai (gemini nano) is unavailable in this browser. enable chrome://flags/#prompt-api-for-gemini-nano or pick another provider with an api key in settings.';

const NOT_ALLOWED_MESSAGE =
  'chrome needs a click inside tabwhisker (or Settings -> check gemini nano) once to start downloading gemini nano.';

function isNotAllowedError(err: unknown): boolean {
  if (!err) return false;
  const name = err instanceof Error ? err.name : '';
  const msg = err instanceof Error ? err.message : String(err);
  return name === 'NotAllowedError' || /NotAllowedError|user activation|user gesture/i.test(msg);
}

function normalizeCreateError(err: unknown): Error {
  if (isNotAllowedError(err)) return new Error(NOT_ALLOWED_MESSAGE);
  return err instanceof Error ? err : new Error(String(err));
}

function truncatePromptContent(content: string, maxChars: number): string {
  return content.length > maxChars ? content.slice(-maxChars) : content;
}

async function canUseMultimodalImage(api: LanguageModelGlobal): Promise<boolean> {
  if (typeof api.availability !== 'function') return false;
  try {
    const status = normalizeAvailability(
      await api.availability({ expectedInputs: [{ type: 'text' }, { type: 'image' }] }),
    );
    return status !== 'unavailable';
  } catch {
    return false;
  }
}

async function createSessionWithFallback(
  api: LanguageModelGlobal,
  request: Request,
  useMultimodal: boolean,
): Promise<{ session: PromptSession; lastPrompt: PromptInput }> {
  if (useMultimodal) {
    try {
      const { initialPrompts, lastPrompt } = buildMultimodalPrompt(request);
      const createOptions: Record<string, unknown> = {
        expectedInputs: [{ type: 'text' }, { type: 'image' }],
      };
      if (initialPrompts.length) {
        createOptions.initialPrompts = initialPrompts;
      } else if (request.system.trim()) {
        createOptions.systemPrompt = request.system.trim();
      }
      if (request.signal) createOptions.signal = request.signal;
      const session = await api.create(createOptions);
      return { session, lastPrompt };
    } catch (err) {
      if (isNotAllowedError(err)) throw normalizeCreateError(err);
    }
  }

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
    yield { type: 'error', message: UNAVAILABLE_MESSAGE };
    return;
  }

  let useConstraint = Boolean(request.jsonSchema?.schema);
  let currentWantImages = requestHasImages(request) && (await canUseMultimodalImage(api));
  let { session, lastPrompt } = await createSessionWithFallback(api, request, currentWantImages);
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
        if (currentWantImages) {
          currentWantImages = false;
          session.destroy?.();
          ({ session, lastPrompt } = await createSessionWithFallback(api, request, false));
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
    throw new Error(UNAVAILABLE_MESSAGE);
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
