import { describe, expect, it } from 'vitest';
import { buildParams, capabilitiesFor, FALLBACK_BETA, toMessages } from '~/llm/anthropic';
import { buildBody as buildGoogleBody, readChunk as readGoogleChunk, toContents } from '~/llm/google';
import { buildBody as buildOpenaiBody, readChunk as readOpenaiChunk, toChatMessages } from '~/llm/openai';
import { createSseParser, describeHttpError } from '~/llm/sse';
import { AUTOFILL_RESPONSE_SCHEMA } from '~/shared/autofill';
import { matchesAny, matchKnown } from '~/shared/match';
import { imagePart, textPart, type Request, type Turn } from '~/shared/types';

const turns: Turn[] = [
  { role: 'user', parts: [textPart('what is this?'), imagePart('AAAA')] },
  { role: 'assistant', parts: [textPart('a cat.')] },
];

function request(overrides: Partial<Request> = {}): Request {
  return {
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    apiKey: 'sk-ant-test',
    system: 'be useful.',
    turns,
    effort: 'high',
    maxTokens: 16_000,
    ...overrides,
  };
}

describe('matchKnown', () => {
  const table = { 'gpt-5': 1, 'gpt-5-mini': 2, 'claude-opus-5-5': 3 };

  it('prefers an exact hit, then the longest prefix', () => {
    expect(matchKnown('gpt-5', table)).toBe(1);
    expect(matchKnown('gpt-5-mini', table)).toBe(2);
    expect(matchKnown('gpt-5-2026-01-01', table)).toBe(1);
  });

  it('only matches at a separator', () => {
    expect(matchKnown('gpt-50', table)).toBeNull();
    expect(matchKnown('gpt-5x', table)).toBeNull();
  });

  it('is blank- and case-safe', () => {
    expect(matchKnown('  CLAUDE-OPUS-5-5  ', table)).toBe(3);
    expect(matchKnown('', table)).toBeNull();
  });

  it('backs matchesAny', () => {
    expect(matchesAny('gpt-5-mini', ['gpt-5-mini'])).toBe(true);
    expect(matchesAny('gpt-4', ['gpt-5'])).toBe(false);
  });
});

describe('anthropic capabilities', () => {
  it('gives current models adaptive thinking, effort and a fallback', () => {
    expect(capabilitiesFor('claude-opus-5-5')).toEqual({
      adaptiveThinking: true,
      effort: true,
      fallbacks: true,
    });
  });

  it('leaves the fallback off where the api does not take it', () => {
    expect(capabilitiesFor('claude-haiku-5-5').fallbacks).toBe(false);
    expect(capabilitiesFor('claude-haiku-5-5').adaptiveThinking).toBe(true);
  });

  it('treats an unknown id as plain, so a new model id still works', () => {
    expect(capabilitiesFor('claude-something-unreleased')).toEqual({
      adaptiveThinking: false,
      effort: false,
      fallbacks: false,
    });
  });

  it('recognises a dated snapshot of a known model', () => {
    expect(capabilitiesFor('claude-opus-5-5@20260401').effort).toBe(true);
  });
});

describe('anthropic request body', () => {
  it('asks for a readable thinking summary, prompt caching, and the chosen effort', () => {
    const params = buildParams(request({ effort: 'low' }));
    expect(params.thinking).toEqual({ type: 'adaptive', display: 'summarized' });
    expect(params.output_config).toEqual({ effort: 'low' });
    expect(params.system).toEqual([
      { type: 'text', text: 'be useful.', cache_control: { type: 'ephemeral' } },
    ]);
    // multi-turn conversations also mark the penultimate turn for prefix caching.
    const msgs = params.messages as { content: { cache_control?: unknown }[] }[];
    expect(msgs[0]!.content[1]!.cache_control).toEqual({ type: 'ephemeral' });
  });

  it('attaches native json_schema output_config when jsonSchema is requested', () => {
    const params = buildParams(request({ effort: 'low', jsonSchema: AUTOFILL_RESPONSE_SCHEMA }));
    expect(params.output_config).toEqual({
      effort: 'low',
      format: { type: 'json_schema', schema: AUTOFILL_RESPONSE_SCHEMA.schema },
    });
  });

  it('opts into the server-side refusal fallback', () => {
    const params = buildParams(request());
    expect(params.betas).toEqual([FALLBACK_BETA]);
    expect(params.fallbacks).toBe('default');
  });

  it('sends nothing but the essentials for an unknown model id', () => {
    const params = buildParams(request({ model: 'claude-next-gen' }));
    expect(params.thinking).toBeUndefined();
    expect(params.output_config).toBeUndefined();
    expect(params.fallbacks).toBeUndefined();
    expect(params.betas).toBeUndefined();
    expect(Object.keys(params).sort()).toEqual(['max_tokens', 'messages', 'model', 'system']);
  });

  it('never sends a thinking budget, which current models reject', () => {
    expect(JSON.stringify(buildParams(request()))).not.toContain('budget_tokens');
  });

  it('converts parts into anthropic content blocks', () => {
    expect(toMessages(turns)).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'what is this?' },
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'AAAA' } },
        ],
      },
      { role: 'assistant', content: [{ type: 'text', text: 'a cat.' }] },
    ]);
  });
});

describe('openai request body', () => {
  it('puts the system prompt in its own leading message', () => {
    const messages = toChatMessages('be useful.', turns);
    expect(messages[0]).toEqual({ role: 'system', content: 'be useful.' });
  });

  it('omits the system message when there is none', () => {
    expect(toChatMessages('   ', turns)[0]!.role).toBe('user');
  });

  it('sends images as data urls and text-only turns as plain strings', () => {
    const messages = toChatMessages('', turns);
    expect(messages[0]!.content).toEqual([
      { type: 'text', text: 'what is this?' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA', detail: 'auto' } },
    ]);
    expect(messages[1]!.content).toBe('a cat.');
  });

  it('asks for usage, which the endpoint otherwise leaves out', () => {
    const body = buildOpenaiBody(request({ provider: 'openai', model: 'gpt-6.2-sol' }));
    expect(body.stream).toBe(true);
    expect(body.stream_options).toEqual({ include_usage: true });
    expect(body.max_completion_tokens).toBe(16_000);
    expect(body.response_format).toBeUndefined();
  });

  it('emits strict json_schema response_format when jsonSchema is requested', () => {
    const body = buildOpenaiBody(
      request({ provider: 'openai', model: 'gpt-6.2-sol', jsonSchema: AUTOFILL_RESPONSE_SCHEMA }),
    );
    expect(body.response_format).toEqual({
      type: 'json_schema',
      json_schema: {
        name: AUTOFILL_RESPONSE_SCHEMA.name,
        strict: true,
        schema: AUTOFILL_RESPONSE_SCHEMA.schema,
      },
    });
  });
});

describe('openai chunk reading', () => {
  it('collects delta text', () => {
    expect(readOpenaiChunk({ choices: [{ delta: { content: 'hel' } }] }).text).toBe('hel');
  });

  it('survives the empty opening and closing chunks', () => {
    expect(readOpenaiChunk({}).text).toBe('');
    expect(readOpenaiChunk({ choices: [{ delta: {} }] }).text).toBe('');
    expect(readOpenaiChunk({ choices: [{ delta: { content: null } }] }).text).toBe('');
  });

  it('picks up the finish reason', () => {
    expect(readOpenaiChunk({ choices: [{ delta: {}, finish_reason: 'stop' }] }).finishReason).toBe('stop');
  });

  it('reads usage and separates cached input', () => {
    const read = readOpenaiChunk({
      usage: { prompt_tokens: 1000, completion_tokens: 50, prompt_tokens_details: { cached_tokens: 400 } },
    });
    expect(read.usage).toEqual({ inputTokens: 600, outputTokens: 50, cacheReadTokens: 400 });
  });
});

describe('google request body', () => {
  it('renames the assistant role to model', () => {
    expect(toContents(turns).map((content) => content.role)).toEqual(['user', 'model']);
  });

  it('sends images inline', () => {
    expect(toContents(turns)[0]!.parts[1]).toEqual({
      inlineData: { mimeType: 'image/jpeg', data: 'AAAA' },
    });
  });

  it('carries the system prompt as a system instruction', () => {
    const body = buildGoogleBody(request({ provider: 'google', model: 'gemini-4-hydrogen' }));
    expect(body.systemInstruction).toEqual({ parts: [{ text: 'be useful.' }] });
    expect(body.generationConfig).toEqual({ maxOutputTokens: 16_000 });
  });

  it('leaves the system instruction out when empty', () => {
    const body = buildGoogleBody(request({ provider: 'google', system: '  ' }));
    expect(body.systemInstruction).toBeUndefined();
  });

  it('emits responseMimeType and responseSchema (without additionalProperties) for structured outputs', () => {
    const body = buildGoogleBody(
      request({ provider: 'google', model: 'gemini-4-hydrogen', jsonSchema: AUTOFILL_RESPONSE_SCHEMA }),
    );
    const cfg = body.generationConfig as Record<string, unknown>;
    expect(cfg.responseMimeType).toBe('application/json');
    expect(cfg.responseSchema).toBeDefined();
    expect(JSON.stringify(cfg.responseSchema)).not.toContain('additionalProperties');
  });
});

describe('google chunk reading', () => {
  it('separates answer text from summarised reasoning', () => {
    const read = readGoogleChunk({
      candidates: [{ content: { parts: [{ text: 'hmm', thought: true }, { text: 'answer' }] } }],
    });
    expect(read.reasoning).toBe('hmm');
    expect(read.text).toBe('answer');
  });

  it('counts reasoning tokens as output', () => {
    const read = readGoogleChunk({
      usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 30 },
    });
    expect(read.usage).toEqual({ inputTokens: 100, outputTokens: 50 });
  });

  it('surfaces a blocked prompt', () => {
    expect(readGoogleChunk({ promptFeedback: { blockReason: 'SAFETY' } }).blockReason).toBe('SAFETY');
  });

  it('is unbothered by an empty chunk', () => {
    expect(readGoogleChunk({})).toEqual({ text: '', reasoning: '' });
  });
});

describe('sse parser', () => {
  it('yields one event per blank-line-separated block', () => {
    const parser = createSseParser();
    expect(parser.push('data: one\n\ndata: two\n\n')).toEqual([{ data: 'one' }, { data: 'two' }]);
  });

  it('waits for an event split across chunks', () => {
    const parser = createSseParser();
    expect(parser.push('data: hel')).toEqual([]);
    expect(parser.push('lo\n\n')).toEqual([{ data: 'hello' }]);
  });

  it('keeps the event name when one is sent', () => {
    const parser = createSseParser();
    expect(parser.push('event: message_stop\ndata: {}\n\n')).toEqual([
      { event: 'message_stop', data: '{}' },
    ]);
  });

  it('joins multi-line data and skips comments', () => {
    const parser = createSseParser();
    expect(parser.push(': keep alive\ndata: a\ndata: b\n\n')).toEqual([{ data: 'a\nb' }]);
  });

  it('handles crlf line endings', () => {
    const parser = createSseParser();
    expect(parser.push('data: one\r\n\r\n')).toEqual([{ data: 'one' }]);
  });

  it('returns a trailing event with no blank line only on flush', () => {
    const parser = createSseParser();
    expect(parser.push('data: last')).toEqual([]);
    expect(parser.flush()).toEqual([{ data: 'last' }]);
    expect(parser.flush()).toEqual([]);
  });

  it('strips exactly one leading space after the colon', () => {
    const parser = createSseParser();
    expect(parser.push('data:  padded\n\n')).toEqual([{ data: ' padded' }]);
  });
});

describe('describeHttpError', () => {
  it('digs the message out of a provider error body', () => {
    expect(describeHttpError(401, '{"error":{"message":"invalid x-api-key","type":"auth"}}')).toBe(
      '401: invalid x-api-key',
    );
    expect(describeHttpError(404, '[{"error":{"message":"model not found"}}]')).toBe(
      '404: model not found',
    );
  });

  it('falls back to the raw body when it is not json', () => {
    expect(describeHttpError(500, 'upstream exploded')).toBe('500: upstream exploded');
  });

  it('truncates a very long body', () => {
    expect(describeHttpError(500, 'x'.repeat(1000))).toHaveLength(303);
  });

  it('still says something useful for an empty body', () => {
    expect(describeHttpError(502, '')).toBe('request failed with status 502');
  });
});

describe('custom openai-compatible endpoint', () => {
  it('uses max_tokens instead of max_completion_tokens for custom provider compatibility', () => {
    const body = buildOpenaiBody({
      provider: 'custom',
      model: 'llama3.2-vision',
      apiKey: '',
      baseUrl: 'http://localhost:11434/v1',
      system: 'Be concise.',
      turns: [{ role: 'user', parts: [textPart('hi')] }],
      effort: 'low',
      maxTokens: 2048,
    });
    expect(body.max_tokens).toBe(2048);
    expect(body.max_completion_tokens).toBeUndefined();
  });
});

describe('anthropic structured output schema normalization', () => {
  it('recursively sets additionalProperties: false on all object nodes', () => {
    const params = buildParams(
      request({
        model: 'claude-sonnet-4-6',
        effort: 'low',
        jsonSchema: {
          name: 'nested_test',
          schema: {
            type: 'object',
            required: ['outer', 'items'],
            properties: {
              outer: {
                type: 'object',
                properties: {
                  flag: { type: 'boolean' },
                },
              },
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: { name: { type: 'string' } },
                },
              },
            },
          },
        },
      }),
    );

    const format = (params.output_config as { format: { schema: Record<string, unknown> } }).format;
    const schema = format.schema as {
      additionalProperties?: boolean;
      properties: {
        outer: { additionalProperties?: boolean };
        items: { items: { additionalProperties?: boolean } };
      };
    };
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties.outer.additionalProperties).toBe(false);
    expect(schema.properties.items.items.additionalProperties).toBe(false);
  });

  it('produces a valid closed schema across nested objects on claude-sonnet-4-6', () => {
    const turnSchema = {
      name: 'provider_turn_test',
      schema: {
        type: 'object',
        required: ['thought', 'tool', 'meta'],
        properties: {
          thought: { type: 'string' },
          tool: { type: 'string', enum: ['answer', 'fill'] },
          meta: {
            type: 'object',
            required: ['argsJson', 'tags'],
            properties: {
              argsJson: { type: 'string' },
              tags: {
                type: 'array',
                items: {
                  type: 'object',
                  required: ['key', 'value'],
                  properties: {
                    key: { type: 'string' },
                    value: { type: 'string' },
                  },
                },
              },
            },
          },
        },
      },
    };

    const params = buildParams(
      request({
        model: 'claude-sonnet-4-6',
        effort: 'low',
        jsonSchema: turnSchema,
      }),
    );

    const format = (params.output_config as { format: { schema: unknown } }).format;
    const missingAdditionalProps = (node: unknown): boolean => {
      if (Array.isArray(node)) return node.some(missingAdditionalProps);
      if (!node || typeof node !== 'object') return false;
      const obj = node as Record<string, unknown>;
      if (obj.type === 'object' && obj.additionalProperties !== false) return true;
      return Object.values(obj).some(missingAdditionalProps);
    };

    expect((format.schema as { additionalProperties?: boolean }).additionalProperties).toBe(false);
    expect(missingAdditionalProps(format.schema)).toBe(false);

    const googleBody = buildGoogleBody(
      request({
        provider: 'google',
        model: 'gemini-4-hydrogen',
        jsonSchema: turnSchema,
      }),
    );
    const genCfg = googleBody.generationConfig as { responseSchema?: Record<string, unknown> };
    expect(JSON.stringify(genCfg.responseSchema)).not.toContain('additionalProperties');
  });
});

describe('turn role merging & custom openai compatibility', () => {
  it('merges consecutive same-role turns and drops empty text blocks in Anthropic and Google adapters', () => {
    const weirdTurns: Turn[] = [
      { role: 'user', parts: [textPart('first')] },
      { role: 'user', parts: [textPart(''), textPart('second')] },
      { role: 'assistant', parts: [textPart('reply')] },
      { role: 'user', parts: [textPart('')] },
    ];

    const anthropicMsgs = toMessages(weirdTurns);
    expect(anthropicMsgs).toHaveLength(3);
    expect(anthropicMsgs[0]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'first' },
        { type: 'text', text: 'second' },
      ],
    });
    expect(anthropicMsgs[2]).toEqual({ role: 'user', content: [{ type: 'text', text: ' ' }] });

    const googleContents = toContents(weirdTurns);
    expect(googleContents).toHaveLength(3);
    expect(googleContents[0]).toEqual({
      role: 'user',
      parts: [{ text: 'first' }, { text: 'second' }],
    });
    expect(googleContents[1]?.role).toBe('model');
    expect(googleContents[2]).toEqual({ role: 'user', parts: [{ text: ' ' }] });
  });

  it('omits stream_options on custom OpenAI-compatible servers while keeping it for OpenAI', () => {
    const customBody = buildOpenaiBody({
      provider: 'custom',
      model: 'llama3.2-vision',
      apiKey: '',
      baseUrl: 'http://localhost:11434/v1',
      system: 'Be concise.',
      turns: [{ role: 'user', parts: [textPart('hi')] }],
      effort: 'low',
      maxTokens: 1024,
    });
    expect(customBody.stream_options).toBeUndefined();

    const openaiBody = buildOpenaiBody({
      provider: 'openai',
      model: 'gpt-6.2-sol',
      apiKey: 'sk-test',
      system: 'Be concise.',
      turns: [{ role: 'user', parts: [textPart('hi')] }],
      effort: 'low',
      maxTokens: 1024,
    });
    expect(openaiBody.stream_options).toEqual({ include_usage: true });
  });
});
