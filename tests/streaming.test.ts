// end-to-end tests of the two fetch-based adapters: a real sse body goes in,
// a sequence of stream events comes out. the network is the only thing faked.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { FALLBACK_BETA, streamAnthropic, verifyAnthropic } from '~/llm/anthropic';
import { streamGoogle } from '~/llm/google';
import { streamOpenai } from '~/llm/openai';
import { createSseParser } from '~/llm/sse';
import {
  streamChromeAi,
  tryChromeRewriter,
  tryChromeSummarizer,
  verifyChromeAi,
} from '~/llm/chrome-ai';
import { runStream, verifyKey } from '~/llm/stream';
import { imagePart, textPart, type Request, type StreamEvent } from '~/shared/types';

function sseResponse(chunks: string[], init: ResponseInit = {}): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
    ...init,
  });
}

function stubFetch(response: Response | (() => Response)): ReturnType<typeof vi.fn> {
  const mock = vi.fn(async () => (typeof response === 'function' ? response() : response));
  vi.stubGlobal('fetch', mock);
  return mock;
}

async function collect(stream: AsyncGenerator<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

function request(overrides: Partial<Request> = {}): Request {
  return {
    provider: 'openai',
    model: 'gpt-6.2-sol',
    apiKey: 'sk-test',
    system: 'be useful.',
    turns: [{ role: 'user', parts: [textPart('hello')] }],
    effort: 'high',
    maxTokens: 1000,
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('streamOpenai', () => {
  it('turns a streamed completion into text, usage and done', async () => {
    stubFetch(
      sseResponse([
        'data: {"choices":[{"delta":{"content":"the answer"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":" is 42"}}]}\n\n',
        'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":8}}\n\n',
        'data: [DONE]\n\n',
      ]),
    );

    const events = await collect(streamOpenai(request()));
    expect(events).toEqual([
      { type: 'text', text: 'the answer' },
      { type: 'text', text: ' is 42' },
      { type: 'usage', usage: { inputTokens: 120, outputTokens: 8 } },
      { type: 'done', stopReason: 'stop' },
    ]);
  });

  it('reassembles an event split across network chunks', async () => {
    stubFetch(sseResponse(['data: {"choices":[{"delta":{"con', 'tent":"split"}}]}\n\n', 'data: [DONE]\n\n']));
    const events = await collect(streamOpenai(request()));
    expect(events[0]).toEqual({ type: 'text', text: 'split' });
  });

  it('sends the key, the model and the images', async () => {
    const mock = stubFetch(sseResponse(['data: [DONE]\n\n']));
    await collect(
      streamOpenai(
        request({
          turns: [
            {
              role: 'user',
              parts: [{ kind: 'image', mediaType: 'image/jpeg', base64: 'AAAA' }, textPart('what?')],
            },
          ],
        }),
      ),
    );

    const [url, init] = mock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer sk-test');
    const body = JSON.parse(init.body as string) as { messages: { content: unknown }[] };
    expect(JSON.stringify(body.messages)).toContain('data:image/jpeg;base64,AAAA');
  });

  it('reports an http failure as an error event, not a throw', async () => {
    stubFetch(
      new Response('{"error":{"message":"invalid api key"}}', {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const events = await collect(streamOpenai(request()));
    expect(events).toEqual([{ type: 'error', message: '401: invalid api key' }]);
  });

  it('skips a malformed chunk instead of giving up on the stream', async () => {
    stubFetch(
      sseResponse([
        'data: {"choices":[{"delta":{"content":"a"}}]}\n\n',
        'data: not json at all\n\n',
        'data: {"choices":[{"delta":{"content":"b"}}]}\n\n',
        'data: [DONE]\n\n',
      ]),
    );
    const events = await collect(streamOpenai(request()));
    expect(events.filter((event) => event.type === 'text')).toHaveLength(2);
  });
});

describe('streamGoogle', () => {
  const googleRequest = request({ provider: 'google', model: 'gemini-4-hydrogen' });

  it('separates reasoning from the answer and totals the tokens', async () => {
    stubFetch(
      sseResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"weighing it up","thought":true}]}}]}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":"the answer"}]}}]}\n\n',
        'data: {"candidates":[{"content":{"parts":[{"text":" is 42"}]},"finishReason":"STOP"}],' +
          '"usageMetadata":{"promptTokenCount":90,"candidatesTokenCount":6,"thoughtsTokenCount":14}}\n\n',
      ]),
    );

    const events = await collect(streamGoogle(googleRequest));
    expect(events).toEqual([
      { type: 'reasoning', text: 'weighing it up' },
      { type: 'text', text: 'the answer' },
      { type: 'text', text: ' is 42' },
      { type: 'usage', usage: { inputTokens: 90, outputTokens: 20 } },
      { type: 'done', stopReason: 'STOP' },
    ]);
  });

  it('puts the key in the header and the model in the path', async () => {
    const mock = stubFetch(sseResponse(['data: {"candidates":[]}\n\n']));
    await collect(streamGoogle(googleRequest));
    const [url, init] = mock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:streamGenerateContent?alt=sse',
    );
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('sk-test');
  });

  it('reports a blocked prompt', async () => {
    stubFetch(sseResponse(['data: {"promptFeedback":{"blockReason":"SAFETY"}}\n\n']));
    const events = await collect(streamGoogle(googleRequest));
    expect(events).toEqual([{ type: 'error', message: 'the request was blocked (SAFETY).' }]);
  });

  it('flags an early stop that is neither stop nor max tokens', async () => {
    stubFetch(
      sseResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"partial"}]},"finishReason":"RECITATION"}]}\n\n',
      ]),
    );
    const events = await collect(streamGoogle(googleRequest));
    expect(events.at(-1)).toEqual({
      type: 'error',
      message: 'the model stopped early (recitation).',
    });
  });

  it('treats a truncated answer as a normal finish', async () => {
    stubFetch(
      sseResponse([
        'data: {"candidates":[{"content":{"parts":[{"text":"cut"}]},"finishReason":"MAX_TOKENS"}]}\n\n',
      ]),
    );
    const events = await collect(streamGoogle(googleRequest));
    expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'MAX_TOKENS' });
  });
});

describe('runStream', () => {
  it('refuses to call out without a key', async () => {
    const mock = stubFetch(sseResponse([]));
    const events = await collect(runStream(request({ apiKey: '   ' })));
    expect(events[0]?.type).toBe('error');
    expect(events[0]).toMatchObject({ message: expect.stringContaining('no api key') });
    expect(mock).not.toHaveBeenCalled();
  });

  it('refuses to call out without a model id', async () => {
    const mock = stubFetch(sseResponse([]));
    const events = await collect(runStream(request({ model: '' })));
    expect(events[0]).toMatchObject({ message: expect.stringContaining('no model id') });
    expect(mock).not.toHaveBeenCalled();
  });

  it('loads the right adapter and streams through it', async () => {
    stubFetch(
      sseResponse(['data: {"choices":[{"delta":{"content":"hi"}}]}\n\n', 'data: [DONE]\n\n']),
    );
    const events = await collect(runStream(request()));
    expect(events[0]).toEqual({ type: 'text', text: 'hi' });
  });

  it('turns a thrown network failure into an error event', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network unreachable');
      }),
    );
    const events = await collect(runStream(request()));
    expect(events).toEqual([{ type: 'error', message: 'network unreachable' }]);
  });

  it('treats an abort as a clean stop rather than a failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new DOMException('aborted', 'AbortError');
      }),
    );
    const events = await collect(runStream(request()));
    expect(events).toEqual([{ type: 'done', stopReason: 'aborted' }]);
  });

  it('streams from a custom localhost endpoint without an api key and omits Authorization header', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
        return sseResponse(['data: {"choices":[{"delta":{"content":"local ok"}}]}\n\n', 'data: [DONE]\n\n']);
      }),
    );

    const events = await collect(
      runStream(
        request({
          provider: 'custom',
          model: 'llama3.2-vision',
          apiKey: '',
          baseUrl: 'http://localhost:11434/v1/',
        }),
      ),
    );
    expect(calls[0]?.url).toBe('http://localhost:11434/v1/chat/completions');
    expect(calls[0]?.headers.authorization).toBeUndefined();
    expect(events[0]).toEqual({ type: 'text', text: 'local ok' });
  });

  it('verifies a custom local endpoint via /models list fallback when /models/:id returns 404', async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        urls.push(url);
        if (url.endsWith('/models/llama3.2-vision')) {
          return new Response('not found', { status: 404 });
        }
        return new Response(JSON.stringify({ data: [{ id: 'llama3.2-vision' }, { id: 'qwen2.5vl:7b' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );

    const outcome = await verifyKey('custom', 'llama3.2-vision', '', undefined, 'http://localhost:11434/v1');
    expect(outcome.ok).toBe(true);
    expect(urls).toEqual([
      'http://localhost:11434/v1/models/llama3.2-vision',
      'http://localhost:11434/v1/models',
    ]);
  });

  it('streams on-device Chrome Built-in AI (Gemini Nano) keyless with structured responseConstraint & Rewriter', async () => {
    let capturedConstraint: unknown = null;
    let destroyed = false;

    const fakeLanguageModel = {
      availability: async () => 'available',
      create: async () => ({
        promptStreaming: async function* (_prompt: string, opts?: { responseConstraint?: unknown }) {
          capturedConstraint = opts?.responseConstraint ?? null;
          // simulate cumulative chunks (older Chrome) -> adapter emits clean deltas without duplication.
          yield '{"actions":';
          yield '{"actions":[{"op":"fill"}]}';
        },
        destroy: () => {
          destroyed = true;
        },
      }),
    };
    const fakeRewriter = {
      availability: async () => 'available',
      create: async () => ({
        rewrite: async (text: string) => `${text} (refined)`,
        destroy: () => {},
      }),
    };

    const g = globalThis as Record<string, unknown>;
    g.LanguageModel = fakeLanguageModel;
    g.Rewriter = fakeRewriter;
    try {
      const schema = { name: 'plan', schema: { type: 'object' } };
      const events = await collect(
        runStream(
          request({
            provider: 'chrome-ai',
            model: 'gemini-nano',
            apiKey: '',
            jsonSchema: schema,
          }),
        ),
      );
      const joined = events
        .filter((e): e is { type: 'text'; text: string } => e.type === 'text')
        .map((e) => e.text)
        .join('');
      expect(joined).toBe('{"actions":[{"op":"fill"}]}');
      expect(capturedConstraint).toEqual({ type: 'object' });
      expect(destroyed).toBe(true);

      const verified = await verifyKey('chrome-ai', 'gemini-nano', '');
      expect(verified.ok).toBe(true);
      expect(verified.message).toContain('gemini nano');

      const rewritten = await tryChromeRewriter('hello world', 'be concise');
      expect(rewritten).toBe('hello world (refined)');
    } finally {
      delete g.LanguageModel;
      delete g.Rewriter;
    }
  });

  it('tracks Gemini Nano downloadprogress on verifyChromeAi and uses Chrome Summarizer when available', async () => {
    const percents: number[] = [];
    let availabilityState: string = 'downloadable';
    let sessionDestroyed = false;

    const fakeModel = {
      availability: async () => availabilityState,
      create: async (opts: Record<string, unknown>) => {
        const monitor = opts.monitor as
          | ((target: {
              addEventListener: (
                type: string,
                cb: (ev: { loaded?: number; total?: number }) => void,
              ) => void;
            }) => void)
          | undefined;
        let emit: ((ev: { loaded?: number; total?: number }) => void) | undefined;
        monitor?.({
          addEventListener: (type, cb) => {
            if (type === 'downloadprogress') emit = cb;
          },
        });
        emit?.({ loaded: 0, total: 1 });
        emit?.({ loaded: 50, total: 200 });
        emit?.({ loaded: 1, total: 1 });
        availabilityState = 'available';
        return {
          promptStreaming: async function* () {
            yield 'ok';
          },
          destroy: () => {
            sessionDestroyed = true;
          },
        };
      },
    };

    let summarizerDestroyed = false;
    const fakeSummarizer = {
      availability: async () => 'available',
      create: async () => ({
        summarize: async (input: string) => `- key point from ${input.slice(0, 12)}`,
        destroy: () => {
          summarizerDestroyed = true;
        },
      }),
    };

    const g = globalThis as Record<string, unknown>;
    g.LanguageModel = fakeModel;
    g.Summarizer = fakeSummarizer;
    try {
      const status = await verifyChromeAi(undefined, (p) => percents.push(p.percent));
      expect(status).toBe('available');
      expect(percents).toEqual([0, 25, 100]);
      expect(sessionDestroyed).toBe(true);

      const summary = await tryChromeSummarizer('tabwhisker local summarizer input');
      expect(summary).toBe('- key point from tabwhisker l');
      expect(summarizerDestroyed).toBe(true);

      expect(await tryChromeSummarizer('   ')).toBeNull();
      expect(await tryChromeRewriter('   ', 'be concise')).toBeNull();

      delete g.LanguageModel;
      delete g.Summarizer;
      await expect(verifyChromeAi()).rejects.toThrow(/unavailable/i);
      expect(await tryChromeSummarizer('hello world')).toBeNull();
      expect(await tryChromeRewriter('hello world', 'be concise')).toBeNull();
    } finally {
      delete g.LanguageModel;
      delete g.Summarizer;
      delete g.Rewriter;
    }
  });

  it('sends multimodal image blobs to Chrome AI when supported and falls back to text-only otherwise', async () => {
    const createCalls: Record<string, unknown>[] = [];
    let capturedPromptInput: unknown = null;

    const multimodalModel = {
      availability: async () => 'available',
      create: async (opts: Record<string, unknown>) => {
        createCalls.push(opts);
        return {
          promptStreaming: (input: unknown) => {
            capturedPromptInput = input;
            return (async function* () {
              yield 'saw image';
            })();
          },
          destroy: () => {},
        };
      },
    };

    const g = globalThis as Record<string, unknown>;
    g.LanguageModel = multimodalModel;
    try {
      const tinyPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';
      const events = await collect(
        runStream(
          request({
            provider: 'chrome-ai',
            model: 'gemini-nano',
            apiKey: '',
            turns: [{ role: 'user', parts: [imagePart(tinyPng, 'image/png'), textPart('describe')] }],
          }),
        ),
      );
      expect(events.some((e) => e.type === 'text' && e.text === 'saw image')).toBe(true);
      expect(createCalls[0]?.expectedInputs).toEqual([{ type: 'text' }, { type: 'image' }]);
      const promptArray = capturedPromptInput as { role: string; content: { type: string; value: unknown }[] }[];
      expect(Array.isArray(promptArray)).toBe(true);
      expect(promptArray[0]?.content.some((p) => p.type === 'image' && p.value instanceof Blob)).toBe(true);

      // Text-only browser build: availability({ expectedInputs }) reports 'unavailable'
      g.LanguageModel = {
        availability: async (opts?: Record<string, unknown>) =>
          opts?.expectedInputs ? 'unavailable' : 'available',
        create: async () => ({
          promptStreaming: (input: unknown) => {
            capturedPromptInput = input;
            return (async function* () {
              yield 'text fallback ok';
            })();
          },
          destroy: () => {},
        }),
      };
      const fallbackEvents = await collect(
        runStream(
          request({
            provider: 'chrome-ai',
            model: 'gemini-nano',
            apiKey: '',
            turns: [{ role: 'user', parts: [imagePart(tinyPng, 'image/png'), textPart('describe')] }],
          }),
        ),
      );
      expect(fallbackEvents.some((e) => e.type === 'text' && e.text === 'text fallback ok')).toBe(true);
      expect(typeof capturedPromptInput).toBe('string');
      expect(String(capturedPromptInput)).toContain('describe');
    } finally {
      delete g.LanguageModel;
    }
  });
});

describe('streamAnthropic', () => {
  it('streams thinking, text, usage + cache tokens, and sends anthropic-beta header cleanly', async () => {
    const fetchMock = stubFetch(
      sseResponse([
        'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":50,"output_tokens":0,"cache_read_input_tokens":20}}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"pondering"}}\n\n',
        'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"answer"}}\n\n',
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":12}}\n\n',
      ]),
    );

    const events = await collect(
      streamAnthropic(request({ provider: 'anthropic', model: 'claude-opus-5-5', apiKey: 'sk-ant-123' })),
    );
    expect(events).toEqual([
      { type: 'reasoning', text: 'pondering' },
      { type: 'text', text: 'answer' },
      { type: 'usage', usage: { inputTokens: 50, outputTokens: 12, cacheReadTokens: 20 } },
      { type: 'done', stopReason: 'end_turn' },
    ]);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    const headers = init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('sk-ant-123');
    expect(headers['anthropic-beta']).toBe(FALLBACK_BETA);
    expect(headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    const parsedBody = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(parsedBody.stream).toBe(true);
    expect(parsedBody.betas).toBeUndefined();
  });

  it('turns refusal stop_reason into a clear error and verifies models via GET', async () => {
    stubFetch(
      sseResponse([
        'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"refusal","stop_details":{"category":"safety"}},"usage":{"output_tokens":0}}\n\n',
      ]),
    );
    const events = await collect(
      streamAnthropic(request({ provider: 'anthropic', model: 'claude-opus-5-5', apiKey: 'sk-ant-123' })),
    );
    expect(events[1]).toEqual({
      type: 'error',
      message: 'the model declined to answer (safety content). try rephrasing, or switch model in settings.',
    });

    const verifyFetch = stubFetch(new Response('{}', { status: 200 }));
    await verifyAnthropic('claude-opus-5-5', 'sk-ant-123');
    expect((verifyFetch.mock.calls[0] as [string])[0]).toBe(
      'https://api.anthropic.com/v1/models/claude-opus-5-5',
    );
  });
});

describe('createSseParser (linear O(N) cursor scanner)', () => {
  it('handles mixed LF/CRLF boundaries and split \\r\\n\\r|\\n chunks cleanly', () => {
    const parser = createSseParser();
    const out = [
      ...parser.push('data: one\n\ndata: two\r\n\r\ndata: three\r\n\ndata: four\n\r\n'),
      ...parser.push('event: delta\r\ndata: split\r\n\r'),
      ...parser.push('\ndata: tail'),
      ...parser.flush(),
    ];
    expect(out).toEqual([
      { data: 'one' },
      { data: 'two' },
      { data: 'three' },
      { data: 'four' },
      { event: 'delta', data: 'split' },
      { data: 'tail' },
    ]);
  });

  it('parses 2,000 events in a single chunk cleanly and enforces maxBufferChars', () => {
    const parser = createSseParser();
    const bulk = Array.from({ length: 2000 }, (_, i) => `data: tok-${i}\n\n`).join('');
    const events = parser.push(bulk);
    expect(events).toHaveLength(2000);
    expect(events[0]).toEqual({ data: 'tok-0' });
    expect(events[1999]).toEqual({ data: 'tok-1999' });

    const bounded = createSseParser(32);
    expect(() => bounded.push('data: ' + 'x'.repeat(40))).toThrow(/maximum event buffer size/i);
  });
});

describe('streamAnthropic error redaction & streamChromeAi resiliency', () => {
  it('redacts the caller API key if Anthropic HTTP error echoes it', async () => {
    const secret = 'sk-ant-secret-key-999999';
    stubFetch(
      new Response(JSON.stringify({ error: { message: `bad key ${secret}` } }), { status: 401 }),
    );
    await expect(
      collect(
        streamAnthropic(
          request({ provider: 'anthropic', model: 'claude-sonnet-4-6', apiKey: secret }),
        ),
      ),
    ).rejects.toThrow('401: bad key [redacted]');
  });

  it('retries streamChromeAi without responseConstraint when async stream reading fails', async () => {
    const promptStreaming = vi.fn((_input: unknown, opts?: { responseConstraint?: unknown }) => {
      if (opts?.responseConstraint) {
        return {
          async *[Symbol.asyncIterator]() {
            throw new DOMException('constraint unsupported', 'NotSupportedError');
          },
        };
      }
      return {
        async *[Symbol.asyncIterator]() {
          yield '{"thought":"ok","tool":"done","argsJson":"{\\"outcome\\":\\"success\\",\\"summary\\":\\"hi\\"}"}';
        },
      };
    });
    const sessionDestroy = vi.fn();
    vi.stubGlobal('LanguageModel', {
      availability: vi.fn(async () => 'available'),
      create: vi.fn(async () => ({ promptStreaming, destroy: sessionDestroy })),
    });

    try {
      const events = await collect(
        streamChromeAi(
          request({
            provider: 'chrome-ai',
            model: 'gemini-nano',
            apiKey: '',
            jsonSchema: { name: 't', schema: { type: 'object', additionalProperties: false } },
          }),
        ),
      );
      expect(promptStreaming).toHaveBeenCalledTimes(2);
      expect(sessionDestroy).toHaveBeenCalledTimes(1);
      expect(events[0]?.type).toBe('text');
      expect(events[events.length - 1]).toEqual({ type: 'done', stopReason: 'stop' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('turns NotAllowedError from LanguageModel.create into an actionable click message', async () => {
    vi.stubGlobal('LanguageModel', {
      availability: vi.fn(async () => 'downloadable'),
      create: vi.fn(async () => {
        throw new DOMException('Requires a user gesture', 'NotAllowedError');
      }),
    });

    try {
      await expect(
        collect(streamChromeAi(request({ provider: 'chrome-ai', model: 'gemini-nano', apiKey: '' }))),
      ).rejects.toThrow(/click inside tabwhisker/i);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
