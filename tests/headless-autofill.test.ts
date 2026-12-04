import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runHeadlessAutofill } from '~/background/headless-autofill';
import type { DomSnapshot } from '~/shared/autofill';
import type { RuntimeMessage } from '~/shared/protocol';
import { DEFAULT_KEYS, DEFAULT_SETTINGS, KEYS_KEY, SETTINGS_KEY } from '~/shared/settings';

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
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: stored[key] })),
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
});
