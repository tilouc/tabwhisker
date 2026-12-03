// end-to-end tests of the two fetch-based adapters: a real sse body goes in,
// a sequence of stream events comes out. the network is the only thing faked.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { streamGoogle } from '~/llm/google';
import { streamOpenai } from '~/llm/openai';
import { runStream } from '~/llm/stream';
import { textPart, type Request, type StreamEvent } from '~/shared/types';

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
});
