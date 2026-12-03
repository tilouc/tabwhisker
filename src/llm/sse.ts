// a small server-sent-events reader, used by the openai and google adapters.
// the anthropic sdk does its own, so this only has to cover what those two
// actually send.

export interface SseEvent {
  /** the `event:` name, when the stream bothers to send one. */
  event?: string;
  /** the joined `data:` lines of one event. */
  data: string;
}

/**
 * incremental parser: feed it decoded chunks, get back whole events. kept
 * separate from the fetch plumbing so it can be tested without a network.
 */
export function createSseParser(): { push(chunk: string): SseEvent[]; flush(): SseEvent[] } {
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
      buffer += chunk;
      const events: SseEvent[] = [];
      // events are separated by a blank line; \r\n\r\n shows up in the wild too.
      let boundary = buffer.search(/\r?\n\r?\n/);
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary);
        const match = /\r?\n\r?\n/.exec(buffer.slice(boundary))!;
        buffer = buffer.slice(boundary + match[0].length);
        const parsed = parseBlock(block);
        if (parsed) events.push(parsed);
        boundary = buffer.search(/\r?\n\r?\n/);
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

/** pulls a useful sentence out of an error body, whatever shape it is. */
export function describeHttpError(status: number, body: string): string {
  const trimmed = body.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      const message = findMessage(parsed);
      if (message) return `${status}: ${message}`;
    } catch {
      // fall through to the raw body
    }
  }
  const short = trimmed.length > 300 ? `${trimmed.slice(0, 297)}…` : trimmed;
  return short ? `${status}: ${short}` : `request failed with status ${status}`;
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
