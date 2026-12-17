// a small server-sent-events reader, used by the openai and google adapters.
// the anthropic sdk does its own, so this only has to cover what those two
// actually send.

export interface SseEvent {
  /** the `event:` name, when the stream bothers to send one. */
  event?: string;
  /** the joined `data:` lines of one event. */
  data: string;
}

/** max buffered chars for an undelimited SSE block (prevents memory exhaustion from rogue endpoints). */
export const MAX_SSE_BUFFER_CHARS = 2 * 1024 * 1024;
const MAX_ERROR_BODY_BYTES = 16 * 1024;

/**
 * scans forward in linear O(N) time for the next SSE blank-line boundary
 * (`\n\n`, `\r\n\n`, `\n\r\n`, or `\r\n\r\n`) without slicing the buffer per event.
 */
function findSseBoundary(text: string, from: number): { end: number; next: number } | null {
  let pos = from;
  while (pos < text.length) {
    const nl = text.indexOf('\n', pos);
    if (nl === -1) return null;
    const nextIdx = nl + 1;
    if (nextIdx >= text.length) return null;
    const blockEnd = nl > from && text.charCodeAt(nl - 1) === 13 ? nl - 1 : nl;
    const afterChar = text.charCodeAt(nextIdx);
    if (afterChar === 10) {
      return { end: blockEnd, next: nextIdx + 1 };
    }
    if (afterChar === 13 && nextIdx + 1 < text.length && text.charCodeAt(nextIdx + 1) === 10) {
      return { end: blockEnd, next: nextIdx + 2 };
    }
    pos = nextIdx;
  }
  return null;
}

/**
 * incremental parser: feed it decoded chunks, get back whole events. kept
 * separate from the fetch plumbing so it can be tested without a network.
 */
export function createSseParser(maxBufferChars = MAX_SSE_BUFFER_CHARS): {
  push(chunk: string): SseEvent[];
  flush(): SseEvent[];
} {
  let buffer = '';

  const parseBlock = (block: string): SseEvent | null => {
    let event: string | undefined;
    const data: string[] = [];
    for (const rawLine of block.split('\n')) {
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
      if (!line || line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon === -1 ? line : line.slice(0, colon);
      let value = colon === -1 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'event') event = value;
      else if (field === 'data') data.push(value);
    }
    if (!data.length && event === undefined) return null;
    return event === undefined ? { data: data.join('\n') } : { event, data: data.join('\n') };
  };

  return {
    push(chunk: string): SseEvent[] {
      if (buffer.length + chunk.length > maxBufferChars) {
        buffer = '';
        throw new Error('sse stream exceeded maximum event buffer size.');
      }
      if (!chunk) return [];
      buffer += chunk;
      const events: SseEvent[] = [];
      let cursor = 0;
      // events are separated by a blank line; \r\n\r\n shows up in the wild too.
      for (;;) {
        const hit = findSseBoundary(buffer, cursor);
        if (!hit) break;
        const parsed = parseBlock(buffer.slice(cursor, hit.end));
        if (parsed) events.push(parsed);
        cursor = hit.next;
      }
      if (cursor > 0) {
        buffer = cursor >= buffer.length ? '' : buffer.slice(cursor);
      }
      return events;
    },
    /** whatever is left when the body ends without a trailing blank line. */
    flush(): SseEvent[] {
      const rest = buffer;
      buffer = '';
      if (!rest.trim()) return [];
      const parsed = parseBlock(rest);
      return parsed ? [parsed] : [];
    },
  };
}

/** reads a fetch body as a stream of sse events. */
export async function* readSse(response: Response): AsyncGenerator<SseEvent> {
  const body = response.body;
  if (!body) return;
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  const parser = createSseParser();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const event of parser.push(value)) yield event;
    }
    for (const event of parser.flush()) yield event;
  } finally {
    reader.releaseLock();
  }
}

/** reads a bounded prefix of an HTTP error body so hostile endpoints cannot OOM the extension. */
export async function readErrorBody(response: Response, maxBytes = MAX_ERROR_BODY_BYTES): Promise<string> {
  if (!response.body) {
    return (await response.text().catch(() => '')).slice(0, maxBytes);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let out = '';
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      const remaining = maxBytes - total;
      const slice = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      out += decoder.decode(slice, { stream: true });
      total += slice.byteLength;
      if (total >= maxBytes) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
    out += decoder.decode();
  } catch {
    // ignore partial read failure
  } finally {
    reader.releaseLock();
  }
  return out;
}

/** strips API keys and bearer credentials before showing, logging, or persisting error text. */
export function redactSecrets(text: string, extraSecrets: readonly string[] = []): string {
  let out = text;
  for (const secret of extraSecrets) {
    const trimmed = secret.trim();
    if (trimmed.length >= 6) {
      out = out.split(trimmed).join('[redacted]');
    }
  }
  return out
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]')
    .replace(/\b(x-api-key|x-goog-api-key|api[_-]?key)\s*[:=]\s*['"]?[A-Za-z0-9._~+/=-]{8,}['"]?/gi, '$1=[redacted]')
    .replace(/\bsk-ant-[A-Za-z0-9_-]{8,}\b/g, '[redacted]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, '[redacted]')
    .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, '[redacted]')
    .replace(/\bgh[pousr]_[A-Za-z0-9_]{16,}\b/g, '[redacted]');
}

/** pulls a useful sentence out of an error body, whatever shape it is. */
export function describeHttpError(
  status: number,
  body: string,
  extraSecrets: readonly string[] = [],
): string {
  const trimmed = body.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const message = findMessage(parsed);
      if (message) return redactSecrets(`${status}: ${message}`, extraSecrets);
    } catch {
      // fall through to the raw body
    }
  }
  const short = trimmed.length > 300 ? `${trimmed.slice(0, 297)}…` : trimmed;
  return short
    ? redactSecrets(`${status}: ${short}`, extraSecrets)
    : `request failed with status ${status}`;
}

/** Preserves bounded numeric `Retry-After` delay hints on 429/503 responses. */
export function appendRetryAfterHint(message: string, retryAfterHeader: string | null): string {
  if (!retryAfterHeader) return message;
  const trimmed = retryAfterHeader.trim();
  if (!/^\d+(?:\.\d+)?$/.test(trimmed)) return message;
  const sec = Math.round(Number(trimmed));
  if (!Number.isFinite(sec) || sec <= 0) return message;
  const bounded = Math.max(1, Math.min(30, sec));
  return `${message} (retry-after: ${bounded}s)`;
}

function findMessage(value: unknown, depth = 0): string | null {
  if (depth > 4 || value === null || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findMessage(item, depth + 1);
      if (found) return found;
    }
    return null;
  }
  const record = value as Record<string, unknown>;
  for (const field of ['message', 'error_description', 'detail']) {
    const candidate = record[field];
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  for (const field of ['error', 'errors', 'data']) {
    if (field in record) {
      const found = findMessage(record[field], depth + 1);
      if (found) return found;
    }
  }
  return null;
}
