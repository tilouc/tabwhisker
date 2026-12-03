// anthropic, through the official sdk.
//
// the model field is free text, so this adapter asks what the id in front of it
// can actually do before it sends anything. a current model gets adaptive
// thinking with a readable summary, the effort dial, and a server-side refusal
// fallback; an id we do not recognise gets a plain request, because sending it
// parameters it has never heard of would turn a working key into a 400.

import Anthropic from '@anthropic-ai/sdk';
import { matchKnown } from '~/shared/match';
import type { Request, StreamEvent, Turn, Usage } from '~/shared/types';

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

export function createClient(apiKey: string): Anthropic {
  return new Anthropic({
    apiKey,
    // the ui runs in an extension page, not on a web site: the key never
    // touches the page tabwhisker floats over.
    dangerouslyAllowBrowser: true,
    maxRetries: 1,
  });
}

function toContent(turn: Turn): Anthropic.ContentBlockParam[] {
  return turn.parts.map((part) =>
    part.kind === 'text'
      ? { type: 'text', text: part.text }
      : {
          type: 'image',
          source: { type: 'base64', media_type: part.mediaType, data: part.base64 },
        },
  );
}

export function toMessages(turns: Turn[]): Anthropic.MessageParam[] {
  return turns.map((turn) => ({ role: turn.role, content: toContent(turn) }));
}

function toUsage(usage: Anthropic.Usage): Usage {
  const result: Usage = {
    inputTokens: usage.input_tokens ?? 0,
    outputTokens: usage.output_tokens ?? 0,
  };
  if (usage.cache_read_input_tokens) result.cacheReadTokens = usage.cache_read_input_tokens;
  if (usage.cache_creation_input_tokens) result.cacheWriteTokens = usage.cache_creation_input_tokens;
  return result;
}

/** the request body, assembled from what the chosen model supports. */
export function buildParams(request: Request): Record<string, unknown> {
  const capabilities = capabilitiesFor(request.model);
  const params: Record<string, unknown> = {
    model: request.model,
    max_tokens: request.maxTokens,
    system: request.system,
    messages: toMessages(request.turns),
  };
  if (capabilities.adaptiveThinking) {
    // without an explicit display the thinking blocks arrive empty, which in a
    // streaming ui looks like a long stall before anything happens.
    params.thinking = { type: 'adaptive', display: 'summarized' };
  }
  if (capabilities.effort) {
    params.output_config = { effort: request.effort };
  }
  if (capabilities.fallbacks) {
    params.betas = [FALLBACK_BETA];
    // `default` routes by refusal category, so there is no model list to keep
    // up to date here.
    params.fallbacks = 'default';
  }
  return params;
}

function refusalMessage(category: string | null | undefined): string {
  const subject = category ? `${category} content` : 'this request';
  return `the model declined to answer (${subject}). try rephrasing, or switch model in settings.`;
}

export async function* streamAnthropic(request: Request): AsyncGenerator<StreamEvent> {
  const client = createClient(request.apiKey);
  const params = buildParams(request);
  const useBeta = Array.isArray(params.betas);

  // the beta namespace is only needed for the fallback parameter; everything
  // else goes through the plain one.
  const stream = useBeta
    ? client.beta.messages.stream(params as never, { signal: request.signal })
    : client.messages.stream(params as never, { signal: request.signal });

  let usage: Usage = { inputTokens: 0, outputTokens: 0 };

  for await (const event of stream) {
    if (event.type === 'message_start') {
      usage = toUsage(event.message.usage as Anthropic.Usage);
    } else if (event.type === 'content_block_delta') {
      if (event.delta.type === 'thinking_delta') {
        yield { type: 'reasoning', text: event.delta.thinking };
      } else if (event.delta.type === 'text_delta') {
        yield { type: 'text', text: event.delta.text };
      }
    } else if (event.type === 'message_delta') {
      const delta = event.usage as Partial<Anthropic.Usage> | undefined;
      if (delta?.output_tokens) usage = { ...usage, outputTokens: delta.output_tokens };
      if (delta?.input_tokens) usage = { ...usage, inputTokens: delta.input_tokens };
    }
  }

  const final = await stream.finalMessage();
  usage = toUsage(final.usage as Anthropic.Usage);
  yield { type: 'usage', usage };

  if (final.stop_reason === 'refusal') {
    const details = final.stop_details as { category?: string | null } | null | undefined;
    yield { type: 'error', message: refusalMessage(details?.category) };
    return;
  }
  yield { type: 'done', stopReason: final.stop_reason ?? undefined };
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
  const client = createClient(apiKey);
  await client.models.retrieve(model.trim(), undefined, signal ? { signal } : undefined);
}
