// openai (and openai-compatible endpoints like ollama, lm studio, openrouter,
// groq, mistral, deepseek) over plain fetch to streaming chat-completions.
// images travel as data urls, which is the form that endpoint takes.

import { normalizeBaseUrl } from './models';
import { appendRetryAfterHint, describeHttpError, readErrorBody, readSse } from './sse';
import { toDataUrl } from '~/shared/image';
import type { Request, StreamEvent, Turn, Usage } from '~/shared/types';

export const OPENAI_BASE = 'https://api.openai.com/v1';

function resolveEndpointBase(baseUrl?: string): string {
  return normalizeBaseUrl(baseUrl) || OPENAI_BASE;
}

function buildAuthHeaders(apiKey: string, includeContentType: boolean): Record<string, string> {
  const headers: Record<string, string> = {};
  if (includeContentType) headers['content-type'] = 'application/json';
  const trimmed = apiKey.trim();
  if (trimmed) headers.authorization = `Bearer ${trimmed}`;
  return headers;
}

type Content =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail: 'auto' } };

interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | Content[];
}

export function toChatMessages(system: string, turns: Turn[]): ChatMessage[] {
  const messages: ChatMessage[] = [];
  if (system.trim()) messages.push({ role: 'system', content: system });

  for (const turn of turns) {
    const onlyText = turn.parts.every((part) => part.kind === 'text');
    if (onlyText) {
      messages.push({
        role: turn.role,
        content: turn.parts.map((part) => (part.kind === 'text' ? part.text : '')).join('\n\n'),
      });
      continue;
    }
    const content: Content[] = turn.parts.map((part) =>
      part.kind === 'text'
        ? { type: 'text', text: part.text }
        : { type: 'image_url', image_url: { url: toDataUrl(part.mediaType, part.base64), detail: 'auto' } },
    );
    messages.push({ role: turn.role, content });
  }
  return messages;
}

export function buildBody(request: Request): Record<string, unknown> {
  const isCustom = request.provider === 'custom';
  const body: Record<string, unknown> = {
    model: request.model,
    stream: true,
    ...(!isCustom
      ? {
          // without this the final chunk carries no token counts on OpenAI; omit on custom servers for compatibility.
          stream_options: { include_usage: true },
          max_completion_tokens: request.maxTokens,
        }
      : { max_tokens: request.maxTokens }),
    messages: toChatMessages(request.system, request.turns),
  };
  if (request.jsonSchema) {
    body.response_format = {
      type: 'json_schema',
      json_schema: {
        name: request.jsonSchema.name,
        strict: true,
        schema: request.jsonSchema.schema,
      },
    };
  }
  return body;
}

interface ChunkShape {
  choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  } | null;
}

/** pulls text, finish reason and usage out of one streamed chunk. */
export function readChunk(chunk: ChunkShape): {
  text: string;
  finishReason?: string;
  usage?: Usage;
} {
  let text = '';
  let finishReason: string | undefined;
  for (const choice of chunk.choices ?? []) {
    if (typeof choice.delta?.content === 'string') text += choice.delta.content;
    if (choice.finish_reason) finishReason = choice.finish_reason;
  }
  const result: { text: string; finishReason?: string; usage?: Usage } = { text };
  if (finishReason) result.finishReason = finishReason;
  if (chunk.usage) {
    const usage: Usage = {
      inputTokens: chunk.usage.prompt_tokens ?? 0,
      outputTokens: chunk.usage.completion_tokens ?? 0,
    };
    const cached = chunk.usage.prompt_tokens_details?.cached_tokens;
    if (cached) {
      usage.cacheReadTokens = cached;
      usage.inputTokens = Math.max(0, usage.inputTokens - cached);
    }
    result.usage = usage;
  }
  return result;
}

export async function* streamOpenai(request: Request): AsyncGenerator<StreamEvent> {
  const base = resolveEndpointBase(request.baseUrl);
  const init: RequestInit = {
    method: 'POST',
    headers: buildAuthHeaders(request.apiKey, true),
    body: JSON.stringify(buildBody(request)),
  };
  if (request.signal) init.signal = request.signal;

  const response = await fetch(`${base}/chat/completions`, init);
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
    if (event.data === '[DONE]') break;
    let chunk: ChunkShape;
    try {
      chunk = JSON.parse(event.data) as ChunkShape;
    } catch {
      continue;
    }
    const read = readChunk(chunk);
    if (read.text) yield { type: 'text', text: read.text };
    if (read.finishReason) finishReason = read.finishReason;
    if (read.usage) usage = read.usage;
  }

  if (usage) yield { type: 'usage', usage };
  yield finishReason ? { type: 'done', stopReason: finishReason } : { type: 'done' };
}

/**
 * retrieving the model validates key/endpoint and id in one free call.
 * custom servers (Ollama, LM Studio) that only implement `GET /models` fall
 * back cleanly to listing available models.
 */
export async function verifyOpenai(
  model: string,
  apiKey: string,
  signal?: AbortSignal,
  baseUrl?: string,
): Promise<void> {
  const base = resolveEndpointBase(baseUrl);
  const targetModel = model.trim();
  const init: RequestInit = { headers: buildAuthHeaders(apiKey, false) };
  if (signal) init.signal = signal;

  const response = await fetch(`${base}/models/${encodeURIComponent(targetModel)}`, init);
  if (response.ok) return;

  if (base !== OPENAI_BASE && (response.status === 404 || response.status === 405)) {
    const listResponse = await fetch(`${base}/models`, init);
    if (listResponse.ok) {
      const payload = (await listResponse.json().catch(() => null)) as
        | { data?: { id?: string }[] }
        | null;
      const ids = Array.isArray(payload?.data)
        ? payload.data.map((entry) => entry.id ?? '').filter(Boolean)
        : [];
      if (!ids.length || ids.includes(targetModel)) return;
      throw new Error(
        `model "${targetModel}" was not found at ${base} (available: ${ids.slice(0, 5).join(', ')}).`,
      );
    }
  }

  throw new Error(describeHttpError(response.status, await readErrorBody(response), [apiKey]));
}
