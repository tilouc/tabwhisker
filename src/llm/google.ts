// google (gemini), over plain fetch to streamGenerateContent with ?alt=sse.
// images go inline as base64, and the assistant role is called `model` here.

import { appendRetryAfterHint, describeHttpError, readErrorBody, readSse } from './sse';
import type { Request, StreamEvent, Turn, Usage } from '~/shared/types';

export const GOOGLE_BASE = 'https://generativelanguage.googleapis.com/v1beta';

type GooglePart = { text: string } | { inlineData: { mimeType: string; data: string } };

export interface GoogleContent {
  role: 'user' | 'model';
  parts: GooglePart[];
}

export function toContents(turns: Turn[]): GoogleContent[] {
  const merged: GoogleContent[] = [];
  for (const turn of turns) {
    const role: 'user' | 'model' = turn.role === 'assistant' ? 'model' : 'user';
    const parts: GooglePart[] = [];
    for (const part of turn.parts) {
      if (part.kind === 'text') {
        if (part.text.length > 0) parts.push({ text: part.text });
      } else {
        parts.push({ inlineData: { mimeType: part.mediaType, data: part.base64 } });
      }
    }
    const safeParts: GooglePart[] = parts.length ? parts : [{ text: ' ' }];
    const prev = merged[merged.length - 1];
    if (prev && prev.role === role) {
      prev.parts.push(...safeParts);
    } else {
      merged.push({ role, parts: safeParts });
    }
  }
  return merged;
}

/** strips JSON Schema keywords (like `additionalProperties`) that Gemini's responseSchema rejects. */
function toGeminiSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(toGeminiSchema);
  if (!node || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (key === 'additionalProperties') continue;
    out[key] = toGeminiSchema(value);
  }
  return out;
}

export function buildBody(request: Request): Record<string, unknown> {
  const generationConfig: Record<string, unknown> = { maxOutputTokens: request.maxTokens };
  if (request.jsonSchema) {
    generationConfig.responseMimeType = 'application/json';
    generationConfig.responseSchema = toGeminiSchema(request.jsonSchema.schema);
  }
  const body: Record<string, unknown> = {
    contents: toContents(request.turns),
    generationConfig,
  };
  if (request.system.trim()) {
    body.systemInstruction = { parts: [{ text: request.system }] };
  }
  return body;
}

interface ChunkShape {
  candidates?: {
    content?: { parts?: { text?: string; thought?: boolean }[] };
    finishReason?: string;
  }[];
  usageMetadata?: {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    thoughtsTokenCount?: number;
    cachedContentTokenCount?: number;
  };
  promptFeedback?: { blockReason?: string };
}

export function readChunk(chunk: ChunkShape): {
  text: string;
  reasoning: string;
  finishReason?: string;
  usage?: Usage;
  blockReason?: string;
} {
  let text = '';
  let reasoning = '';
  let finishReason: string | undefined;

  for (const candidate of chunk.candidates ?? []) {
    for (const part of candidate.content?.parts ?? []) {
      if (typeof part.text !== 'string') continue;
      // gemini marks a summarised reasoning part with `thought`.
      if (part.thought) reasoning += part.text;
      else text += part.text;
    }
    if (candidate.finishReason) finishReason = candidate.finishReason;
  }

  const result: {
    text: string;
    reasoning: string;
    finishReason?: string;
    usage?: Usage;
    blockReason?: string;
  } = { text, reasoning };
  if (finishReason) result.finishReason = finishReason;
  if (chunk.promptFeedback?.blockReason) result.blockReason = chunk.promptFeedback.blockReason;
  if (chunk.usageMetadata) {
    const meta = chunk.usageMetadata;
    const usage: Usage = {
      inputTokens: meta.promptTokenCount ?? 0,
      // reasoning tokens are billed as output but reported separately.
      outputTokens: (meta.candidatesTokenCount ?? 0) + (meta.thoughtsTokenCount ?? 0),
    };
    if (meta.cachedContentTokenCount) {
      usage.cacheReadTokens = meta.cachedContentTokenCount;
      usage.inputTokens = Math.max(0, usage.inputTokens - meta.cachedContentTokenCount);
    }
    result.usage = usage;
  }
  return result;
}

export async function* streamGoogle(request: Request): AsyncGenerator<StreamEvent> {
  const model = encodeURIComponent(request.model.trim());
  const init: RequestInit = {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-goog-api-key': request.apiKey,
    },
    body: JSON.stringify(buildBody(request)),
  };
  if (request.signal) init.signal = request.signal;

  const response = await fetch(`${GOOGLE_BASE}/models/${model}:streamGenerateContent?alt=sse`, init);
  if (!response.ok) {
    const retryAfter =
      response.status === 429 || response.status === 503 ? response.headers.get('retry-after') : null;
    yield {
      type: 'error',
      message: appendRetryAfterHint(
        describeHttpError(response.status, await readErrorBody(response), [request.apiKey]),
        retryAfter,
      ),
    };
    return;
  }

  let usage: Usage | null = null;
  let finishReason: string | undefined;

  for await (const event of readSse(response)) {
    if (!event.data.trim() || event.data === '[DONE]') continue;
    let chunk: ChunkShape;
    try {
      chunk = JSON.parse(event.data) as ChunkShape;
    } catch {
      continue;
    }
    const read = readChunk(chunk);
    if (read.blockReason) {
      yield { type: 'error', message: `the request was blocked (${read.blockReason}).` };
      return;
    }
    if (read.reasoning) yield { type: 'reasoning', text: read.reasoning };
    if (read.text) yield { type: 'text', text: read.text };
    if (read.finishReason) finishReason = read.finishReason;
    if (read.usage) usage = read.usage;
  }

  if (usage) yield { type: 'usage', usage };
  if (finishReason && finishReason !== 'STOP' && finishReason !== 'MAX_TOKENS') {
    yield { type: 'error', message: `the model stopped early (${finishReason.toLowerCase()}).` };
    return;
  }
  yield finishReason ? { type: 'done', stopReason: finishReason } : { type: 'done' };
}

/** a metadata read: free, and it checks the model id as well as the key. */
export async function verifyGoogle(
  model: string,
  apiKey: string,
  signal?: AbortSignal,
): Promise<void> {
  const id = encodeURIComponent(model.trim());
  const init: RequestInit = { headers: { 'x-goog-api-key': apiKey } };
  if (signal) init.signal = signal;
  const response = await fetch(`${GOOGLE_BASE}/models/${id}`, init);
  if (!response.ok) {
    throw new Error(describeHttpError(response.status, await readErrorBody(response), [apiKey]));
  }
}
