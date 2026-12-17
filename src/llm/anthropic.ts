// anthropic over direct fetch + SSE (matching openai.ts and google.ts so the
// MV3 service worker and panel stay lightweight without bundling a 400 KB SDK).
//
// the model field is free text, so this adapter asks what the id in front of it
// can actually do before it sends anything. a current model gets adaptive
// thinking with a readable summary, the effort dial, and a server-side refusal
// fallback; an id we do not recognise gets a plain request, because sending it
// parameters it has never heard of would turn a working key into a 400.

import { appendRetryAfterHint, describeHttpError, readErrorBody, readSse } from './sse';
import { matchKnown } from '~/shared/match';
import type { Request, StreamEvent, Turn, Usage } from '~/shared/types';

export const ANTHROPIC_BASE = 'https://api.anthropic.com/v1';
export const ANTHROPIC_VERSION = '2023-06-01';

export interface ModelCapabilities {
  /** `thinking: {type: "adaptive"}` instead of a token budget. */
  adaptiveThinking: boolean;
  /** `output_config.effort`. */
  effort: boolean;
  /** the server-side `fallbacks` parameter, for a safety refusal. */
  fallbacks: boolean;
}

const PLAIN: ModelCapabilities = { adaptiveThinking: false, effort: false, fallbacks: false };
const MODERN: ModelCapabilities = { adaptiveThinking: true, effort: true, fallbacks: false };
const MODERN_WITH_FALLBACK: ModelCapabilities = {
  adaptiveThinking: true,
  effort: true,
  fallbacks: true,
};

/**
 * what each family we know about accepts. anything missing from this table
 * falls through to a plain request.
 */
const CAPABILITIES: Record<string, ModelCapabilities> = {
  'claude-fable-5-2': MODERN_WITH_FALLBACK,
  'claude-mythos-5-2': MODERN_WITH_FALLBACK,
  'claude-fable-5-1': MODERN_WITH_FALLBACK,
  'claude-fable-5': MODERN,
  'claude-opus-5-5': MODERN_WITH_FALLBACK,
  'claude-opus-5': MODERN_WITH_FALLBACK,
  'claude-sonnet-5-5': MODERN_WITH_FALLBACK,
  'claude-opus-4-8': MODERN,
  'claude-opus-4-7': MODERN,
  'claude-opus-4-6': MODERN,
  'claude-sonnet-5': MODERN,
  'claude-sonnet-4-6': MODERN,
  'claude-haiku-5-5': MODERN,
};

export function capabilitiesFor(model: string): ModelCapabilities {
  return matchKnown(model, CAPABILITIES) ?? PLAIN;
}

export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

type AnthropicContentBlock =
  | { type: 'text'; text: string; cache_control?: { type: 'ephemeral' } }
  | {
      type: 'image';
      source: { type: 'base64'; media_type: 'image/jpeg' | 'image/png' | 'image/webp'; data: string };
      cache_control?: { type: 'ephemeral' };
    };

export interface AnthropicMessageParam {
  role: 'user' | 'assistant';
  content: AnthropicContentBlock[];
}

interface RawAnthropicUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

function toContent(turn: Turn): AnthropicContentBlock[] {
  const blocks: AnthropicContentBlock[] = [];
  for (const part of turn.parts) {
    if (part.kind === 'text') {
      if (part.text.length > 0) {
        blocks.push({ type: 'text', text: part.text });
      }
    } else {
      blocks.push({
        type: 'image',
        source: { type: 'base64', media_type: part.mediaType, data: part.base64 },
      });
    }
  }
  return blocks.length ? blocks : [{ type: 'text', text: ' ' }];
}

export function toMessages(turns: Turn[]): AnthropicMessageParam[] {
  const merged: AnthropicMessageParam[] = [];
  for (const turn of turns) {
    const content = toContent(turn);
    const prev = merged[merged.length - 1];
    if (prev && prev.role === turn.role) {
      prev.content.push(...content);
    } else {
      merged.push({ role: turn.role, content });
    }
  }
  return merged;
}

function toUsage(usage: RawAnthropicUsage | undefined): Usage {
  const result: Usage = {
    inputTokens: usage?.input_tokens ?? 0,
    outputTokens: usage?.output_tokens ?? 0,
  };
  if (usage?.cache_read_input_tokens) result.cacheReadTokens = usage.cache_read_input_tokens;
  if (usage?.cache_creation_input_tokens) result.cacheWriteTokens = usage.cache_creation_input_tokens;
  return result;
}

/** attaches an ephemeral cache breakpoint to the penultimate turn in multi-turn chats. */
function withTurnCaching(messages: AnthropicMessageParam[]): AnthropicMessageParam[] {
  if (messages.length < 2) return messages;
  const cacheIdx = messages.length - 2;
  return messages.map((msg, idx) => {
    if (idx !== cacheIdx || !Array.isArray(msg.content) || !msg.content.length) {
      return msg;
    }
    const blocks = msg.content.map((block, bIdx) =>
      bIdx === msg.content.length - 1
        ? ({ ...block, cache_control: { type: 'ephemeral' } } as AnthropicContentBlock)
        : block,
    );
    return { role: msg.role, content: blocks };
  });
}

/**
 * Anthropic's structured outputs (`output_config.format.schema`) reject any
 * `type: "object"` schema node that omits `"additionalProperties": false`.
 * Enforce it recursively so no caller can ever trip HTTP 400 on a nested object.
 */
function toAnthropicSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(toAnthropicSchema);
  if (!node || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    out[key] = toAnthropicSchema(value);
  }
  if (out.type === 'object') {
    out.additionalProperties = false;
  }
  return out;
}

/** the request body, assembled from what the chosen model supports. */
export function buildParams(request: Request): Record<string, unknown> {
  const capabilities = capabilitiesFor(request.model);
  const baseMessages = toMessages(request.turns);
  const useCaching = capabilities.adaptiveThinking;

  const system: unknown =
    useCaching && request.system.trim()
      ? [{ type: 'text', text: request.system, cache_control: { type: 'ephemeral' } }]
      : request.system;

  const params: Record<string, unknown> = {
    model: request.model,
    max_tokens: request.maxTokens,
    system,
    messages: useCaching ? withTurnCaching(baseMessages) : baseMessages,
  };
  if (capabilities.adaptiveThinking) {
    // without an explicit display the thinking blocks arrive empty, which in a
    // streaming ui looks like a long stall before anything happens.
    params.thinking = { type: 'adaptive', display: 'summarized' };
  }
  if (capabilities.effort) {
    const outputConfig: Record<string, unknown> = { effort: request.effort };
    if (request.jsonSchema) {
      outputConfig.format = {
        type: 'json_schema',
        schema: toAnthropicSchema(request.jsonSchema.schema),
      };
    }
    params.output_config = outputConfig;
  }
  if (capabilities.fallbacks) {
    params.betas = [FALLBACK_BETA];
    // `default` routes by refusal category, so there is no model list to keep
    // up to date here.
    params.fallbacks = 'default';
  }
  return params;
}

function buildHeaders(apiKey: string, betas?: string[], includeContentType = true): Record<string, string> {
  const headers: Record<string, string> = {
    'x-api-key': apiKey.trim(),
    'anthropic-version': ANTHROPIC_VERSION,
    // the ui and worker run inside the extension, never on the host page.
    'anthropic-dangerous-direct-browser-access': 'true',
  };
  if (includeContentType) headers['content-type'] = 'application/json';
  if (betas && betas.length > 0) headers['anthropic-beta'] = betas.join(',');
  return headers;
}

function refusalMessage(category: string | null | undefined): string {
  const subject = category ? `${category} content` : 'this request';
  return `the model declined to answer (${subject}). try rephrasing, or switch model in settings.`;
}

interface AnthropicSseEvent {
  type?: string;
  message?: {
    usage?: RawAnthropicUsage;
    stop_reason?: string | null;
    stop_details?: { category?: string | null } | null;
  };
  delta?: {
    type?: string;
    text?: string;
    thinking?: string;
    stop_reason?: string | null;
    stop_details?: { category?: string | null } | null;
  };
  usage?: RawAnthropicUsage;
  error?: { message?: string; type?: string };
}

export async function* streamAnthropic(request: Request): AsyncGenerator<StreamEvent> {
  const rawParams = buildParams(request);
  const betas = Array.isArray(rawParams.betas)
    ? rawParams.betas.filter((entry): entry is string => typeof entry === 'string')
    : undefined;
  const body: Record<string, unknown> = { ...rawParams, stream: true };
  delete body.betas;

  const response = await fetch(`${ANTHROPIC_BASE}/messages`, {
    method: 'POST',
    headers: buildHeaders(request.apiKey, betas, true),
    body: JSON.stringify(body),
    signal: request.signal,
  });

  if (!response.ok) {
    const detail = await readErrorBody(response);
    const retryAfter =
      response.status === 429 || response.status === 503 ? response.headers.get('retry-after') : null;
    throw new Error(appendRetryAfterHint(describeHttpError(response.status, detail, [request.apiKey]), retryAfter));
  }

  let usage: Usage = { inputTokens: 0, outputTokens: 0 };
  let stopReason: string | undefined;
  let refusalCategory: string | null | undefined;

  for await (const sse of readSse(response)) {
    let event: AnthropicSseEvent;
    try {
      event = JSON.parse(sse.data) as AnthropicSseEvent;
    } catch {
      continue;
    }
    if (event.type === 'message_start') {
      usage = toUsage(event.message?.usage);
    } else if (event.type === 'content_block_delta') {
      if (event.delta?.type === 'thinking_delta' && event.delta.thinking) {
        yield { type: 'reasoning', text: event.delta.thinking };
      } else if (event.delta?.type === 'text_delta' && event.delta.text) {
        yield { type: 'text', text: event.delta.text };
      }
    } else if (event.type === 'message_delta') {
      if (event.usage?.output_tokens !== undefined) {
        usage = { ...usage, outputTokens: event.usage.output_tokens };
      }
      if (event.usage?.input_tokens !== undefined) {
        usage = { ...usage, inputTokens: event.usage.input_tokens };
      }
      if (event.usage?.cache_read_input_tokens) {
        usage = { ...usage, cacheReadTokens: event.usage.cache_read_input_tokens };
      }
      if (event.usage?.cache_creation_input_tokens) {
        usage = { ...usage, cacheWriteTokens: event.usage.cache_creation_input_tokens };
      }
      if (typeof event.delta?.stop_reason === 'string') {
        stopReason = event.delta.stop_reason;
      }
      if (event.delta?.stop_details?.category !== undefined) {
        refusalCategory = event.delta.stop_details.category;
      }
    } else if (event.type === 'error') {
      yield {
        type: 'error',
        message: event.error?.message || 'anthropic stream error.',
      };
      return;
    }
  }

  yield { type: 'usage', usage };

  if (stopReason === 'refusal') {
    yield { type: 'error', message: refusalMessage(refusalCategory) };
    return;
  }
  yield { type: 'done', stopReason };
}

/**
 * a free check that the key works and the model id exists: retrieving the model
 * costs no tokens, and a wrong id comes back 404 rather than silently failing
 * on the first real question.
 */
export async function verifyAnthropic(
  model: string,
  apiKey: string,
  signal?: AbortSignal,
): Promise<void> {
  const response = await fetch(
    `${ANTHROPIC_BASE}/models/${encodeURIComponent(model.trim())}`,
    {
      method: 'GET',
      headers: buildHeaders(apiKey, undefined, false),
      signal,
    },
  );
  if (!response.ok) {
    const detail = await readErrorBody(response);
    throw new Error(describeHttpError(response.status, detail, [apiKey]));
  }
}
