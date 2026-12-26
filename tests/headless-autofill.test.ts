import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LAST_AUTOFILL_CONTEXT_KEY,
  runHeadlessAutofill,
} from '~/background/headless-autofill';
import type { DomSnapshot } from '~/shared/autofill';
import type { RuntimeMessage } from '~/shared/protocol';
import { DEFAULT_KEYS, DEFAULT_SETTINGS, KEYS_KEY, SETTINGS_KEY } from '~/shared/settings';
import { learnPlaybookActions, SITE_CACHE_KEY, siteKeyForUrl } from '~/shared/site-cache';

function sseResponse(events: { event?: string; data: string }[]): Response {
  const payload = events
    .map((entry) =>
      entry.event ? `event: ${entry.event}\ndata: ${entry.data}\n\n` : `data: ${entry.data}\n\n`,
    )
    .join('');
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(payload));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

const sampleSnapshot: DomSnapshot = {
  snapshotId: 'snap-sw-1',
  url: 'https://example.com/order',
  title: 'Pizza Order',
  viewport: { width: 1280, height: 800 },
  truncated: false,
  pageText: 'Please fill out your customer name and preferred pizza size below to place your test order.',
  fields: [
    { index: 1, kind: 'text', label: 'Customer name', rect: { x: 100, y: 100, w: 200, h: 30 } },
  ],
};

describe('runHeadlessAutofill (service worker environment)', () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;
  const originalFetch = globalThis.fetch;

  let stored: Record<string, unknown> = {};

  beforeEach(() => {
    stored = {
      [SETTINGS_KEY]: { ...DEFAULT_SETTINGS, provider: 'openai', autofillMode: 'suggest' },
      [KEYS_KEY]: { ...DEFAULT_KEYS, openai: 'sk-test-12345678901234567890' },
    };
    let sessionStored: Record<string, unknown> = {};
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: stored[key] })),
        },
        session: {
          get: vi.fn(async (key: string) => ({ [key]: sessionStored[key] })),
          set: vi.fn(async (items: Record<string, unknown>) => {
            sessionStored = { ...sessionStored, ...items };
          }),
        },
      },
    };
  });

  afterEach(() => {
    (globalThis as { chrome?: unknown }).chrome = originalChrome;
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('runs DOM-first autofill in suggest mode without window/document and without opening the window', async () => {
    expect(typeof (globalThis as { document?: unknown }).document).toBe('undefined');

    globalThis.fetch = vi.fn(async () =>
      sseResponse([
        {
          data: JSON.stringify({
            choices: [
              {
                delta: {
                  content:
                    'Filled customer name.\n<AUTOFILL>[{"op":"fill","index":1,"value":"Alice"}]</AUTOFILL>',
                },
                finish_reason: 'stop',
              },
            ],
          }),
        },
        { data: '[DONE]' },
      ]),
    ) as typeof fetch;

    const sent: RuntimeMessage[] = [];
    const openWindow = vi.fn(async () => true);
    const captureTab = vi.fn(async () => ({ ok: false as const, error: 'should not capture in fast mode' }));

    await runHeadlessAutofill(
      { id: 42, url: 'https://example.com/order' } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async (_tabId, msg) => {
          sent.push(msg);
          if (msg.type === 'snapshot-page') return { ok: true, snapshot: sampleSnapshot };
          return { ok: true };
        }),
        captureTab,
        openWindow,
      },
    );

    expect(openWindow).not.toHaveBeenCalled();
    expect(captureTab).not.toHaveBeenCalled();

    const finalSuggestion = [...sent]
      .reverse()
      .find((m) => m.type === 'set-suggestions' && m.focusFirst === true);
    expect(finalSuggestion).toBeDefined();
    if (finalSuggestion?.type === 'set-suggestions') {
      expect(finalSuggestion.plan.actions).toEqual([
        { op: 'fill', index: 1, value: 'Alice', label: 'Customer name' },
      ]);
    }
  });

  it('applies immediately in auto mode without opening the window', async () => {
    stored[SETTINGS_KEY] = { ...DEFAULT_SETTINGS, provider: 'openai', autofillMode: 'auto' };

    globalThis.fetch = vi.fn(async () =>
      sseResponse([
        {
          data: JSON.stringify({
            choices: [
              {
                delta: {
                  content: 'Done.\n<AUTOFILL>[{"op":"fill","index":1,"value":"Alice"}]</AUTOFILL>',
                },
                finish_reason: 'stop',
              },
            ],
          }),
        },
        { data: '[DONE]' },
      ]),
    ) as typeof fetch;

    const sent: RuntimeMessage[] = [];
    const openWindow = vi.fn(async () => true);

    await runHeadlessAutofill(
      { id: 42, url: 'https://example.com/order' } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async (_tabId, msg) => {
          sent.push(msg);
          if (msg.type === 'snapshot-page') return { ok: true, snapshot: sampleSnapshot };
          if (msg.type === 'apply-autofill') {
            return {
              ok: true,
              applyId: 'apply-1',
              appliedCount: 1,
              totalCount: 1,
              outcomes: [{ index: 1, op: 'fill', status: 'applied' }],
            };
          }
          return { ok: true };
        }),
        captureTab: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
        openWindow,
      },
    );

    expect(openWindow).not.toHaveBeenCalled();
    expect(sent.some((m) => m.type === 'apply-autofill')).toBe(true);
    const doneStatus = [...sent].reverse().find((m) => m.type === 'autofill-status');
    expect(doneStatus?.type === 'autofill-status' && doneStatus.text).toContain('filled 1/1');
    expect(doneStatus?.type === 'autofill-status' && doneStatus.text).toContain('alt+shift+z undo');
  });

  it('clicks answer button and Next button on a button-only quiz in auto mode', async () => {
    stored[SETTINGS_KEY] = { ...DEFAULT_SETTINGS, provider: 'openai', autofillMode: 'auto' };

    const quizSnapshot: DomSnapshot = {
      snapshotId: 'snap-quiz-sw',
      url: 'https://gemini.google.com/app',
      title: 'Culture Générale',
      viewport: { width: 1280, height: 800 },
      truncated: false,
      pageText: 'Culture Générale Question 1 of 10. 1. Quel est le plus grand océan de la Terre ?',
      fields: [
        { index: 1, kind: 'option', label: 'A. Océan Pacifique', rect: { x: 300, y: 220, w: 380, h: 48 } },
        { index: 2, kind: 'option', label: 'B. Océan Indien', rect: { x: 300, y: 280, w: 380, h: 48 } },
        { index: 3, kind: 'button', label: 'Next', rect: { x: 640, y: 550, w: 72, h: 36 } },
      ],
    };

    globalThis.fetch = vi.fn(async () =>
      sseResponse([
        {
          data: JSON.stringify({
            choices: [
              {
                delta: {
                  content:
                    'A. Océan Pacifique.\n<AUTOFILL>[{"op":"click-option","index":1,"label":"A. Océan Pacifique"},{"op":"click","index":3,"label":"Next"}]</AUTOFILL>',
                },
                finish_reason: 'stop',
              },
            ],
          }),
        },
        { data: '[DONE]' },
      ]),
    ) as typeof fetch;

    const sent: RuntimeMessage[] = [];
    await runHeadlessAutofill(
      { id: 42, url: 'https://gemini.google.com/app' } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async (_tabId, msg) => {
          sent.push(msg);
          if (msg.type === 'snapshot-page') return { ok: true, snapshot: quizSnapshot };
          if (msg.type === 'apply-autofill') {
            return {
              ok: true,
              appliedCount: 2,
              totalCount: 2,
              outcomes: [
                { index: 1, op: 'click-option', status: 'applied' },
                { index: 3, op: 'click', status: 'applied' },
              ],
            };
          }
          return { ok: true };
        }),
        captureTab: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
        openWindow: vi.fn(async () => true),
      },
    );

    const applyMsg = sent.find((m) => m.type === 'apply-autofill');
    expect(applyMsg?.type === 'apply-autofill' && applyMsg.plan.actions).toEqual([
      { op: 'click-option', index: 1, label: 'A. Océan Pacifique' },
      { op: 'click', index: 3, label: 'Next' },
    ]);
    const doneStatus = [...sent].reverse().find((m) => m.type === 'autofill-status');
    expect(doneStatus?.type === 'autofill-status' && doneStatus.text).toBe('clicked 2/2');
  });

  it('streams through the Anthropic SDK cleanly with no window or document', async () => {
    expect(typeof (globalThis as { document?: unknown }).document).toBe('undefined');
    expect(typeof (globalThis as { window?: unknown }).window).toBe('undefined');

    stored[SETTINGS_KEY] = { ...DEFAULT_SETTINGS, provider: 'anthropic', autofillMode: 'suggest' };
    stored[KEYS_KEY] = { ...DEFAULT_KEYS, anthropic: 'sk-ant-test-12345678901234567890' };

    globalThis.fetch = vi.fn(async () =>
      sseResponse([
        {
          event: 'message_start',
          data: JSON.stringify({
            type: 'message_start',
            message: {
              id: 'msg_test',
              type: 'message',
              role: 'assistant',
              model: 'claude-opus-5-5',
              content: [],
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 12, output_tokens: 0 },
            },
          }),
        },
        {
          event: 'content_block_start',
          data: JSON.stringify({
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'text', text: '' },
          }),
        },
        {
          event: 'content_block_delta',
          data: JSON.stringify({
            type: 'content_block_delta',
            index: 0,
            delta: {
              type: 'text_delta',
              text: 'Filled.\n<AUTOFILL>[{"op":"fill","index":1,"value":"Camille"}]</AUTOFILL>',
            },
          }),
        },
        {
          event: 'content_block_stop',
          data: JSON.stringify({ type: 'content_block_stop', index: 0 }),
        },
        {
          event: 'message_delta',
          data: JSON.stringify({
            type: 'message_delta',
            delta: { stop_reason: 'end_turn', stop_sequence: null },
            usage: { output_tokens: 18 },
          }),
        },
        {
          event: 'message_stop',
          data: JSON.stringify({ type: 'message_stop' }),
        },
      ]),
    ) as typeof fetch;

    const sent: RuntimeMessage[] = [];
    const openWindow = vi.fn(async () => true);

    await runHeadlessAutofill(
      { id: 42, url: 'https://example.com/order' } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async (_tabId, msg) => {
          sent.push(msg);
          if (msg.type === 'snapshot-page') return { ok: true, snapshot: sampleSnapshot };
          return { ok: true };
        }),
        captureTab: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
        openWindow,
      },
    );

    expect(openWindow).not.toHaveBeenCalled();
    const finalSuggestion = [...sent]
      .reverse()
      .find((m) => m.type === 'set-suggestions' && m.focusFirst === true);
    expect(finalSuggestion).toBeDefined();
    if (finalSuggestion?.type === 'set-suggestions') {
      expect(finalSuggestion.plan.actions).toEqual([
        { op: 'fill', index: 1, value: 'Camille', label: 'Customer name' },
      ]);
    }
  });

  it('opens the window only when no api key is configured', async () => {
    stored[KEYS_KEY] = { ...DEFAULT_KEYS };
    const openWindow = vi.fn(async () => true);

    await runHeadlessAutofill(
      { id: 42, url: 'https://example.com/order' } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async () => ({ ok: true })),
        captureTab: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
        openWindow,
      },
    );

    expect(openWindow).toHaveBeenCalledTimes(1);
  });

  it('accepts native structured JSON output and falls back cleanly if a custom model returns 400', async () => {
    stored[SETTINGS_KEY] = { ...DEFAULT_SETTINGS, provider: 'openai', autofillMode: 'suggest' };

    let calls = 0;
    globalThis.fetch = vi.fn(async (_url, init) => {
      calls += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (calls === 1) {
        // first attempt uses strict json_schema; simulate legacy custom model rejecting response_format
        expect(body.response_format).toBeDefined();
        return new Response(
          JSON.stringify({ error: { message: 'response_format json_schema unsupported on this model' } }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        );
      }
      // second attempt gracefully omits response_format and succeeds!
      expect(body.response_format).toBeUndefined();
      return sseResponse([
        {
          data: JSON.stringify({
            choices: [
              {
                delta: {
                  content: 'Done.\n<AUTOFILL>[{"op":"fill","index":1,"value":"FallbackUser"}]</AUTOFILL>',
                },
                finish_reason: 'stop',
              },
            ],
          }),
        },
        { data: '[DONE]' },
      ]);
    }) as typeof fetch;

    const sent: RuntimeMessage[] = [];
    await runHeadlessAutofill(
      { id: 42, url: 'https://example.com/order' } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async (_tabId, msg) => {
          sent.push(msg);
          if (msg.type === 'snapshot-page') return { ok: true, snapshot: sampleSnapshot };
          return { ok: true };
        }),
        captureTab: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
        openWindow: vi.fn(async () => true),
      },
    );

    expect(calls).toBe(2);
    const finalSuggestion = [...sent]
      .reverse()
      .find((m) => m.type === 'set-suggestions' && m.focusFirst === true);
    expect(finalSuggestion?.type === 'set-suggestions' && finalSuggestion.plan.actions).toEqual([
      { op: 'fill', index: 1, value: 'FallbackUser', label: 'Customer name' },
    ]);
  });

  it('routes headless autofill to fastModels[provider] and custom localhost endpoint without an API key', async () => {
    stored[SETTINGS_KEY] = {
      ...DEFAULT_SETTINGS,
      provider: 'custom',
      customBaseUrl: 'http://localhost:11434/v1',
      models: { ...DEFAULT_SETTINGS.models, custom: 'gemma3:27b' },
      fastModels: { custom: 'qwen2.5vl:7b' },
      autofillMode: 'suggest',
    };
    stored[KEYS_KEY] = { ...DEFAULT_KEYS, custom: '' };

    let requestedUrl = '';
    let requestedAuth: string | undefined;
    let requestedModel = '';
    globalThis.fetch = vi.fn(async (url, init) => {
      requestedUrl = String(url);
      const headers = (init?.headers ?? {}) as Record<string, string>;
      requestedAuth = headers.authorization;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      requestedModel = String(body.model ?? '');
      return sseResponse([
        {
          data: JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    actions: [{ op: 'fill', index: 1, value: 'LocalOllama', label: 'Customer name' }],
                  }),
                },
                finish_reason: 'stop',
              },
            ],
          }),
        },
        { data: '[DONE]' },
      ]);
    }) as typeof fetch;

    const sent: RuntimeMessage[] = [];
    const openWindow = vi.fn(async () => true);

    await runHeadlessAutofill(
      { id: 42, url: 'https://example.com/order' } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async (_tabId, msg) => {
          sent.push(msg);
          if (msg.type === 'snapshot-page') return { ok: true, snapshot: sampleSnapshot };
          return { ok: true };
        }),
        captureTab: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
        openWindow,
      },
    );

    expect(openWindow).not.toHaveBeenCalled();
    expect(requestedUrl).toBe('http://localhost:11434/v1/chat/completions');
    expect(requestedAuth).toBeUndefined();
    expect(requestedModel).toBe('qwen2.5vl:7b');
    const finalSuggestion = [...sent]
      .reverse()
      .find((m) => m.type === 'set-suggestions' && m.focusFirst === true);
    expect(finalSuggestion?.type === 'set-suggestions' && finalSuggestion.plan.actions[0]?.value).toBe(
      'LocalOllama',
    );
  });

  it('replays recurring forms from local site cache in 0 LLM calls and self-heals on failure', async () => {
    const profileText = 'Name: Camille Laurent';
    const siteKey = siteKeyForUrl(sampleSnapshot.url)!;
    const playbook = learnPlaybookActions(
      undefined,
      sampleSnapshot,
      [{ op: 'fill', index: 1, value: 'Camille Laurent' }],
      profileText,
      'default',
    )!;

    stored[SETTINGS_KEY] = {
      ...DEFAULT_SETTINGS,
      provider: 'openai',
      autofillMode: 'auto',
      siteCacheEnabled: true,
      autofillProfile: profileText,
    };
    stored[SITE_CACHE_KEY] = { [siteKey]: playbook };

    const fetchSpy = vi.fn(async () => {
      throw new Error('fetch should not be called on cache hit');
    });
    globalThis.fetch = fetchSpy as typeof fetch;

    const sent: RuntimeMessage[] = [];
    await runHeadlessAutofill(
      { id: 42, url: sampleSnapshot.url } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async (_tabId, msg) => {
          sent.push(msg);
          if (msg.type === 'snapshot-page') return { ok: true, snapshot: sampleSnapshot };
          if (msg.type === 'apply-autofill') {
            return {
              ok: true,
              applyId: 'apply-cached-1',
              appliedCount: 1,
              totalCount: 1,
              outcomes: [{ index: 1, op: 'fill', status: 'applied' }],
            };
          }
          return { ok: true };
        }),
        captureTab: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
        openWindow: vi.fn(async () => true),
      },
    );

    expect(fetchSpy).not.toHaveBeenCalled();
    const status = [...sent].reverse().find((m) => m.type === 'autofill-status');
    expect(status?.type === 'autofill-status' && status.text).toContain('cached');
  });

  it('retries classic <AUTOFILL> mode when structured mode returns 422 or unparseable text', async () => {
    stored[SETTINGS_KEY] = { ...DEFAULT_SETTINGS, provider: 'openai', autofillMode: 'suggest' };

    let calls = 0;
    globalThis.fetch = vi.fn(async (_url, init) => {
      calls += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (calls === 1) {
        expect(body.response_format).toBeDefined();
        return new Response(
          JSON.stringify({ error: { message: 'Invalid parameter for this gateway' } }),
          { status: 422, headers: { 'content-type': 'application/json' } },
        );
      }
      expect(body.response_format).toBeUndefined();
      return sseResponse([
        {
          data: JSON.stringify({
            choices: [
              {
                delta: {
                  content: 'Filled.\n<AUTOFILL>[{"op":"fill","index":1,"value":"Rescued422"}]</AUTOFILL>',
                },
                finish_reason: 'stop',
              },
            ],
          }),
        },
        { data: '[DONE]' },
      ]);
    }) as typeof fetch;

    const sent: RuntimeMessage[] = [];
    await runHeadlessAutofill(
      { id: 42, url: 'https://example.com/order' } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async (_tabId, msg) => {
          sent.push(msg);
          if (msg.type === 'snapshot-page') return { ok: true, snapshot: sampleSnapshot };
          return { ok: true };
        }),
        captureTab: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
        openWindow: vi.fn(async () => true),
      },
    );

    expect(calls).toBe(2);
    const finalSuggestion = [...sent]
      .reverse()
      .find((m) => m.type === 'set-suggestions' && m.focusFirst === true);
    expect(finalSuggestion?.type === 'set-suggestions' && finalSuggestion.plan.actions[0]?.value).toBe(
      'Rescued422',
    );
  });

  it('supports full-page scope with 20+ actions, passes scope="page", and uses focusFirst=false for bulk Tab accept', async () => {
    stored[SETTINGS_KEY] = { ...DEFAULT_SETTINGS, provider: 'openai', autofillMode: 'suggest' };

    const fullPageSnapshot: DomSnapshot = {
      snapshotId: 'snap-full-page',
      scope: 'page',
      url: 'https://example.com/long-qcm',
      title: 'Long Multi-Question Survey',
      viewport: { width: 1280, height: 800 },
      truncated: false,
      pageText:
        'Complete all 20 questions on this long form from top to bottom. Question 1 through Question 20 are all visible across the scrollable page.',
      fields: Array.from({ length: 20 }, (_, i) => ({
        index: i + 1,
        kind: 'text' as const,
        label: `Question ${i + 1}`,
        rect: { x: 100, y: 120 + i * 160, w: 320, h: 32 },
      })),
    };

    const twentyActions = fullPageSnapshot.fields.map((f) => ({
      op: 'fill',
      index: f.index,
      value: `answer-${f.index}`,
      label: f.label,
    }));

    let sentUserPrompt = '';
    let sentMaxTokens: number | undefined;
    globalThis.fetch = vi.fn(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: { role: string; content: unknown }[];
        max_completion_tokens?: number;
        max_tokens?: number;
      };
      sentUserPrompt = JSON.stringify(body.messages ?? []);
      sentMaxTokens = body.max_completion_tokens ?? body.max_tokens;
      return sseResponse([
        {
          data: JSON.stringify({
            choices: [
              {
                delta: { content: JSON.stringify({ actions: twentyActions }) },
                finish_reason: 'stop',
              },
            ],
          }),
        },
        { data: '[DONE]' },
      ]);
    }) as typeof fetch;

    const sent: RuntimeMessage[] = [];
    await runHeadlessAutofill(
      { id: 42, url: 'https://example.com/long-qcm' } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async (_tabId, msg) => {
          sent.push(msg);
          if (msg.type === 'snapshot-page') return { ok: true, snapshot: fullPageSnapshot };
          return { ok: true };
        }),
        captureTab: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
        openWindow: vi.fn(async () => true),
      },
      'page',
    );

    const snapReq = sent.find((m) => m.type === 'snapshot-page');
    expect(snapReq?.type === 'snapshot-page' && snapReq.scope).toBe('page');
    expect(sentMaxTokens).toBe(8192);
    expect(sentUserPrompt).toContain('entire page');
    expect(sentUserPrompt).toContain('Interactive fields across the full page (20):');

    const finalSuggestion = [...sent].reverse().find((m) => m.type === 'set-suggestions');
    expect(finalSuggestion?.type === 'set-suggestions').toBe(true);
    if (finalSuggestion?.type === 'set-suggestions') {
      expect(finalSuggestion.focusFirst).toBe(false);
      expect(finalSuggestion.plan.actions).toHaveLength(20);
      expect(finalSuggestion.plan.actions[19]?.value).toBe('answer-20');
    }

    const doneStatus = [...sent].reverse().find((m) => m.type === 'autofill-status');
    expect(doneStatus?.type === 'autofill-status' && doneStatus.text).toContain('full page · 20 ready');

    const ctxReply = await (
      globalThis as { chrome: { storage: { session: { get(k: string): Promise<Record<string, unknown>> } } } }
    ).chrome.storage.session.get(LAST_AUTOFILL_CONTEXT_KEY);
    const savedCtx = ctxReply[LAST_AUTOFILL_CONTEXT_KEY] as { scope: string; summary: string; url: string };
    expect(savedCtx.scope).toBe('page');
    expect(savedCtx.url).toBe('https://example.com/long-qcm');
    expect(savedCtx.summary).toContain('[1 Question 1] fill "answer-1"');
  });

  it('replays a cached playbook BEFORE captureTab even when pageText is empty', async () => {
    const profileText = 'Name: Camille Laurent';
    const sparseSnapshot: DomSnapshot = {
      ...sampleSnapshot,
      pageText: '',
    };
    const siteKey = siteKeyForUrl(sparseSnapshot.url)!;
    const playbook = learnPlaybookActions(
      undefined,
      sparseSnapshot,
      [{ op: 'fill', index: 1, value: 'Camille Laurent' }],
      profileText,
      'default',
    )!;

    stored[SETTINGS_KEY] = {
      ...DEFAULT_SETTINGS,
      provider: 'openai',
      autofillMode: 'suggest',
      siteCacheEnabled: true,
      autofillProfile: profileText,
    };
    stored[SITE_CACHE_KEY] = { [siteKey]: playbook };

    const captureTab = vi.fn(async () => {
      throw new Error('captureTab must not run on deterministic site-cache hit');
    });
    const fetchSpy = vi.fn(async () => {
      throw new Error('fetch must not run on deterministic site-cache hit');
    });
    globalThis.fetch = fetchSpy as typeof fetch;

    const sent: RuntimeMessage[] = [];
    await runHeadlessAutofill(
      { id: 42, url: sparseSnapshot.url } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async (_tabId, msg) => {
          sent.push(msg);
          if (msg.type === 'snapshot-page') return { ok: true, snapshot: sparseSnapshot };
          return { ok: true };
        }),
        captureTab,
        openWindow: vi.fn(async () => true),
      },
    );

    expect(captureTab).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    const suggestion = sent.find((m) => m.type === 'set-suggestions');
    expect(suggestion?.type === 'set-suggestions' && suggestion.plan.actions[0]?.value).toBe(
      'Camille Laurent',
    );
  });

  it('proxies default chrome-ai headless autofill through the panel when worker LanguageModel is unavailable', async () => {
    stored[SETTINGS_KEY] = {
      ...DEFAULT_SETTINGS,
      provider: 'chrome-ai',
      autofillMode: 'suggest',
      siteCacheEnabled: false,
    };

    const proxyChromeAi = vi.fn(async () => ({
      ok: true as const,
      text: JSON.stringify({
        actions: [{ op: 'fill', index: 1, value: 'Alex Rivera', label: 'Full name' }],
      }),
    }));
    const sent: RuntimeMessage[] = [];

    await runHeadlessAutofill(
      { id: 42, url: 'https://example.com/form' } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async (_tabId, msg) => {
          sent.push(msg);
          if (msg.type === 'snapshot-page') return { ok: true, snapshot: sampleSnapshot };
          return { ok: true };
        }),
        captureTab: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
        openWindow: vi.fn(async () => true),
        proxyChromeAi,
      },
      'viewport',
    );

    expect(proxyChromeAi).toHaveBeenCalledTimes(1);
    const suggestion = sent.find((m) => m.type === 'set-suggestions');
    expect(suggestion?.type === 'set-suggestions' && suggestion.plan.actions[0]?.value).toBe(
      'Alex Rivera',
    );
  });

  it('reports unavailable chrome-ai with a neutral info tone and no chrome:// URL (via proxy)', async () => {
    stored[SETTINGS_KEY] = {
      ...DEFAULT_SETTINGS,
      provider: 'chrome-ai',
      autofillMode: 'suggest',
      siteCacheEnabled: false,
    };

    const proxyChromeAi = vi.fn(async () => ({
      ok: false as const,
      error: "chrome's ai is unavailable here.",
      code: 'unavailable' as const,
    }));
    const sent: RuntimeMessage[] = [];

    await runHeadlessAutofill(
      { id: 42, url: 'https://example.com/form' } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async (_tabId, msg) => {
          sent.push(msg);
          if (msg.type === 'snapshot-page') return { ok: true, snapshot: sampleSnapshot };
          return { ok: true };
        }),
        captureTab: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
        openWindow: vi.fn(async () => true),
        proxyChromeAi,
      },
      'viewport',
    );

    expect(proxyChromeAi).toHaveBeenCalledTimes(1);
    const finalStatus = [...sent].reverse().find((m) => m.type === 'autofill-status');
    expect(finalStatus?.type).toBe('autofill-status');
    if (finalStatus?.type === 'autofill-status') {
      expect(finalStatus.tone).toBe('info');
      expect(finalStatus.text).not.toContain('chrome://');
      expect(finalStatus.text.toLowerCase()).not.toContain('flags');
    }
  });

  it('reports unavailable chrome-ai with a neutral info tone and no chrome:// URL (direct without proxy)', async () => {
    stored[SETTINGS_KEY] = {
      ...DEFAULT_SETTINGS,
      provider: 'chrome-ai',
      autofillMode: 'suggest',
      siteCacheEnabled: false,
    };
    const sent: RuntimeMessage[] = [];

    await runHeadlessAutofill(
      { id: 42, url: 'https://example.com/form' } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async (_tabId, msg) => {
          sent.push(msg);
          if (msg.type === 'snapshot-page') return { ok: true, snapshot: sampleSnapshot };
          return { ok: true };
        }),
        captureTab: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
        openWindow: vi.fn(async () => true),
      },
      'viewport',
    );

    const finalStatus = [...sent].reverse().find((m) => m.type === 'autofill-status');
    expect(finalStatus?.type).toBe('autofill-status');
    if (finalStatus?.type === 'autofill-status') {
      expect(finalStatus.tone).toBe('info');
      expect(finalStatus.text).not.toContain('chrome://');
      expect(finalStatus.text.toLowerCase()).not.toContain('flags');
    }
  });
});
