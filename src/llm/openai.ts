// openai, over plain fetch to the streaming chat-completions endpoint.
// images travel as data urls, which is the form that endpoint takes.

import { describeHttpError, readSse } from './sse';
import { toDataUrl } from '~/shared/image';
import type { Request, StreamEvent, Turn, Usage } from '~/shared/types';

export const OPENAI_BASE = 'https://api.openai.com/v1';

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
  return {
    model: request.model,
    stream: true,
    // without this the final chunk carries no token counts at all.
    stream_options: { include_usage: true },
    max_completion_tokens: request.maxTokens,
    messages: toChatMessages(request.system, request.turns),
  };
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
  const init: RequestInit = {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${request.apiKey}`,
    },
    body: JSON.stringify(buildBody(request)),
  };
  if (request.signal) init.signal = request.signal;

  const response = await fetch(`${OPENAI_BASE}/chat/completions`, init);
  if (!response.ok) {
    yield { type: 'error', message: describeHttpError(response.status, await response.text()) };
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

/** retrieving the model validates key and id in one free call. */
export async function verifyOpenai(
  model: string,
  apiKey: string,
  signal?: AbortSignal,
): Promise<void> {
  const init: RequestInit = { headers: { authorization: `Bearer ${apiKey}` } };
  if (signal) init.signal = signal;
  const response = await fetch(`${OPENAI_BASE}/models/${encodeURIComponent(model.trim())}`, init);
  if (!response.ok) throw new Error(describeHttpError(response.status, await response.text()));
}
