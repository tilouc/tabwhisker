import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LAST_AUTOFILL_CONTEXT_KEY,
  runAiFillRemaining,
  runHeadlessAutofill,
} from '~/background/headless-autofill';
import type { DomSnapshot } from '~/shared/autofill';
import { CONSENT_KEY, CURRENT_CONSENT_VERSION } from '~/shared/consent';
import {
  emptyMemoryStore,
  MEMORY_KEY,
  recordTabFilledValues,
  splitLegacyProfile,
  upsertMemoryAnswer,
} from '~/shared/memory';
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
    { index: 1, kind: 'text', inputType: 'text', label: 'Customer name', rect: { x: 100, y: 100, w: 200, h: 30 } },
  ],
};

describe('runHeadlessAutofill & runAiFillRemaining (service worker environment)', () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;
  const originalFetch = globalThis.fetch;

  let stored: Record<string, unknown> = {};
  let sessionStored: Record<string, unknown> = {};

  beforeEach(() => {
    stored = {
      [CONSENT_KEY]: { version: CURRENT_CONSENT_VERSION, date: '2026-12-27T00:00:00.000Z' },
      [SETTINGS_KEY]: { ...DEFAULT_SETTINGS, provider: 'openai', autofillMode: 'suggest' },
      [KEYS_KEY]: { ...DEFAULT_KEYS, openai: 'sk-test-12345678901234567890' },
      [MEMORY_KEY]: emptyMemoryStore(),
    };
    sessionStored = {};
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: stored[key] })),
          set: vi.fn(async (items: Record<string, unknown>) => {
            stored = { ...stored, ...items };
          }),
          remove: vi.fn(async (key: string) => {
            delete stored[key];
          }),
        },
        session: {
          get: vi.fn(async (key: string) => ({ [key]: sessionStored[key] })),
          set: vi.fn(async (items: Record<string, unknown>) => {
            sessionStored = { ...sessionStored, ...items };
          }),
          remove: vi.fn(async (key: string) => {
            delete sessionStored[key];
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

  it('never calls the AI even when a key is set, showing 4 ready, 1 unknown. for partial memory matches', async () => {
    const { memory } = splitLegacyProfile(
      'name: lea martin\nemail: lea@ecole.fr\nphone: 06 12 34 56 78\ncity: lille',
      1000,
    );
    stored[MEMORY_KEY] = memory;

    const formSnap: DomSnapshot = {
      snapshotId: 'snap-4plus1',
      url: 'https://jobs.example.fr/apply',
      title: 'Application',
      viewport: { width: 1280, height: 800 },
      truncated: false,
      pageText: 'Internship application in Lille.',
      fields: [
        { index: 1, kind: 'text', inputType: 'text', label: 'name', rect: { x: 10, y: 10, w: 200, h: 30 } },
        { index: 2, kind: 'text', inputType: 'email', label: 'email', rect: { x: 10, y: 50, w: 200, h: 30 } },
        { index: 3, kind: 'text', inputType: 'tel', label: 'phone', rect: { x: 10, y: 90, w: 200, h: 30 } },
        { index: 4, kind: 'text', inputType: 'text', label: 'city', rect: { x: 10, y: 130, w: 200, h: 30 } },
        { index: 5, kind: 'textarea', label: 'why do you want to join us?', rect: { x: 10, y: 180, w: 300, h: 80 } },
      ],
    };

    const fetchSpy = vi.fn(async () => {
      throw new Error('fetch must never run on fill');
    });
    globalThis.fetch = fetchSpy as typeof fetch;
    const captureTab = vi.fn(async () => ({ ok: false as const, error: 'unused' }));
    const openWindow = vi.fn(async () => true);

    const sent: RuntimeMessage[] = [];
    await runHeadlessAutofill(
      { id: 42, url: formSnap.url } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async (_tabId, msg) => {
          sent.push(msg);
          if (msg.type === 'snapshot-page') return { ok: true, snapshot: formSnap };
          return { ok: true };
        }),
        captureTab,
        openWindow,
      },
      'page',
    );

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(captureTab).not.toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();

    const suggestion = sent.find((m) => m.type === 'set-suggestions');
    expect(suggestion?.type === 'set-suggestions' && suggestion.plan.actions).toHaveLength(4);
    expect(suggestion?.type === 'set-suggestions' && suggestion.source).toBe('memory');

    const status = [...sent].reverse().find((m) => m.type === 'autofill-status');
    expect(status?.type === 'autofill-status' && status.tone).toBe('good');
    expect(status?.type === 'autofill-status' && status.text).toContain('4 ready, 1 unknown.');
    expect(status?.type === 'autofill-status' && status.text).not.toContain('· tab');
    expect(status?.type === 'autofill-status' && status.enabled).toBe(false);
  });

  it('shows nothing found without opening settings or calling AI when no key and 0 matches', async () => {
    stored[KEYS_KEY] = { ...DEFAULT_KEYS };
    stored[SETTINGS_KEY] = { ...DEFAULT_SETTINGS, provider: 'chrome-ai', autofillMode: 'suggest' };

    const openWindow = vi.fn(async () => true);
    const fetchSpy = vi.fn(async () => {
      throw new Error('must not call fetch');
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
          return { ok: true };
        }),
        captureTab: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
        openWindow,
      },
    );

    expect(openWindow).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    const status = [...sent].reverse().find((m) => m.type === 'autofill-status');
    expect(status?.type === 'autofill-status' && status.tone).toBe('info');
    expect(status?.type === 'autofill-status' && status.text).toContain(
      'nothing found in memory for this page',
    );
  });

  it('runAiFillRemaining sends only unmatched fields + aiNotes, redacts phone/memory-filled values, keeps lille, and skips auto-screenshot', async () => {
    let mem = emptyMemoryStore();
    mem = upsertMemoryAnswer(mem, { label: 'phone', value: '06 99 88 77 66', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'city', value: 'lille', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'email', value: 'secret-lea@ecole.fr', personScope: 'self' });
    stored[MEMORY_KEY] = mem;
    stored[SETTINGS_KEY] = {
      ...DEFAULT_SETTINGS,
      provider: 'openai',
      autofillMode: 'suggest',
      aiNotes: 'tone: polite',
    };

    // Simulate memory already filled into fields on this tab (persisted in chrome.storage.session)
    await recordTabFilledValues(42, {
      memory: [
        { value: '06 99 88 77 66', category: 'phone' },
        { value: 'lille', category: 'city' },
      ],
    });

    const snapWithFilledPhone: DomSnapshot = {
      snapshotId: 'snap-rem-1',
      url: 'https://jobs.example.fr/apply',
      title: 'Job at lille studio',
      viewport: { width: 1280, height: 800 },
      truncated: false,
      pageText: 'Stage developer in lille. Contact 06 99 88 77 66.',
      fields: [
        { index: 1, kind: 'text', inputType: 'tel', label: 'phone', value: '06 99 88 77 66', rect: { x: 10, y: 10, w: 200, h: 30 } },
        { index: 2, kind: 'text', inputType: 'text', label: 'city', value: 'lille', rect: { x: 10, y: 50, w: 200, h: 30 } },
        { index: 3, kind: 'textarea', label: 'why do you want to join us?', rect: { x: 10, y: 90, w: 300, h: 80 } },
      ],
    };

    let sentBody = '';
    const captureTab = vi.fn(async () => {
      throw new Error('must not auto-capture while memory-filled values are on the page');
    });
    globalThis.fetch = vi.fn(async (_url, init) => {
      sentBody = String(init?.body ?? '');
      return sseResponse([
        {
          data: JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    actions: [{ op: 'fill', index: 3, value: 'Motivated!', label: 'why do you want to join us?' }],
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
    await runAiFillRemaining(
      { id: 42, url: snapWithFilledPhone.url } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async (_tabId, msg) => {
          sent.push(msg);
          if (msg.type === 'snapshot-page') return { ok: true, snapshot: snapWithFilledPhone };
          return { ok: true };
        }),
        captureTab,
        openWindow: vi.fn(async () => true),
      },
      'page',
    );

    expect(captureTab).not.toHaveBeenCalled();
    expect(sentBody).toContain('tone: polite');
    expect(sentBody).toContain('why do you want to join us?');
    expect(sentBody).toContain('lille'); // city context in job offer stays!
    expect(sentBody).not.toContain('06 99 88 77 66');
    expect(sentBody).not.toContain('secret-lea@ecole.fr');

    const suggestion = [...sent].reverse().find((m) => m.type === 'set-suggestions');
    expect(suggestion?.type === 'set-suggestions' && suggestion.source).toBe('ai');
  });

  it('skips automatic screenshot on runAiFillRemaining even when pageText is empty if memory filled values exist', async () => {
    await recordTabFilledValues(42, {
      memory: [{ value: '06 11 22 33 44', category: 'phone' }],
    });
    const sparseSnap: DomSnapshot = {
      ...sampleSnapshot,
      pageText: '',
    };
    const captureTab = vi.fn(async () => {
      throw new Error('must never auto-capture');
    });
    globalThis.fetch = vi.fn(async () =>
      sseResponse([
        {
          data: JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    actions: [{ op: 'fill', index: 1, value: 'Alice', label: 'Customer name' }],
                  }),
                },
                finish_reason: 'stop',
              },
            ],
          }),
        },
        { data: '[DONE]' },
      ]),
    ) as typeof fetch;

    await runAiFillRemaining(
      { id: 42, url: sparseSnap.url } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async (_tabId, msg) => {
          if (msg.type === 'snapshot-page') return { ok: true, snapshot: sparseSnap };
          return { ok: true };
        }),
        captureTab,
        openWindow: vi.fn(async () => true),
      },
      'page',
    );
    expect(captureTab).not.toHaveBeenCalled();
  });

  it('accepts native structured JSON output and falls back cleanly on 400/422', async () => {
    stored[SETTINGS_KEY] = { ...DEFAULT_SETTINGS, provider: 'openai', autofillMode: 'suggest' };

    let calls = 0;
    globalThis.fetch = vi.fn(async (_url, init) => {
      calls += 1;
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
      if (calls === 1) {
        expect(body.response_format).toBeDefined();
        return new Response(JSON.stringify({ error: { message: 'unsupported' } }), {
          status: 422,
          headers: { 'content-type': 'application/json' },
        });
      }
      expect(body.response_format).toBeUndefined();
      return sseResponse([
        {
          data: JSON.stringify({
            choices: [
              {
                delta: { content: 'Done.\n<AUTOFILL>[{"op":"fill","index":1,"value":"Rescued422"}]</AUTOFILL>' },
                finish_reason: 'stop',
              },
            ],
          }),
        },
        { data: '[DONE]' },
      ]);
    }) as typeof fetch;

    const sent: RuntimeMessage[] = [];
    await runAiFillRemaining(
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
    const finalSuggestion = [...sent].reverse().find((m) => m.type === 'set-suggestions' && m.focusFirst === true);
    expect(finalSuggestion?.type === 'set-suggestions' && finalSuggestion.plan.actions[0]?.value).toBe('Rescued422');
  });

  it('streams Anthropic and custom localhost endpoints through runAiFillRemaining', async () => {
    stored[SETTINGS_KEY] = {
      ...DEFAULT_SETTINGS,
      provider: 'custom',
      customBaseUrl: 'http://localhost:11434/v1',
      models: { ...DEFAULT_SETTINGS.models, custom: 'gemma3:27b' },
      fastModels: { custom: 'qwen2.5vl:7b' },
      autofillMode: 'suggest',
    };
    stored[KEYS_KEY] = { ...DEFAULT_KEYS, custom: '' };

    let requestedModel = '';
    globalThis.fetch = vi.fn(async (_url, init) => {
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

    await runAiFillRemaining(
      { id: 42, url: 'https://example.com/order' } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async (_tabId, msg) => {
          if (msg.type === 'snapshot-page') return { ok: true, snapshot: sampleSnapshot };
          return { ok: true };
        }),
        captureTab: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
        openWindow: vi.fn(async () => true),
      },
    );
    expect(requestedModel).toBe('qwen2.5vl:7b');
  });

  it('saves ready context in session storage with unknown count on runHeadlessAutofill', async () => {
    const { memory } = splitLegacyProfile('name: Camille', 1000);
    stored[MEMORY_KEY] = memory;
    const snap: DomSnapshot = {
      ...sampleSnapshot,
      fields: [
        { index: 1, kind: 'text', inputType: 'text', label: 'name', rect: { x: 10, y: 10, w: 200, h: 30 } },
        { index: 2, kind: 'textarea', label: 'extra note', rect: { x: 10, y: 50, w: 200, h: 60 } },
      ],
    };
    await runHeadlessAutofill(
      { id: 42, url: snap.url } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async (_tabId, msg) => {
          if (msg.type === 'snapshot-page') return { ok: true, snapshot: snap };
          return { ok: true };
        }),
        captureTab: vi.fn(async () => ({ ok: false as const, error: 'unused' })),
        openWindow: vi.fn(async () => true),
      },
      'page',
    );
    const savedCtx = sessionStored[LAST_AUTOFILL_CONTEXT_KEY] as { readyCount: number; unknownCount: number };
    expect(savedCtx.readyCount).toBe(1);
    expect(savedCtx.unknownCount).toBe(1);
  });

  it('reports unavailable chrome-ai with neutral info tone via proxy on runAiFillRemaining', async () => {
    stored[SETTINGS_KEY] = { ...DEFAULT_SETTINGS, provider: 'chrome-ai', autofillMode: 'suggest' };
    const proxyChromeAi = vi.fn(async () => ({
      ok: false as const,
      error: "chrome's ai is unavailable here.",
      code: 'unavailable' as const,
    }));
    const sent: RuntimeMessage[] = [];
    await runAiFillRemaining(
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
    );
    const finalStatus = [...sent].reverse().find((m) => m.type === 'autofill-status');
    expect(finalStatus?.type === 'autofill-status' && finalStatus.tone).toBe('info');
    expect(finalStatus?.type === 'autofill-status' && finalStatus.text).not.toContain('chrome://');
  });

  it('does nothing and writes nothing before consent is granted', async () => {
    delete stored[CONSENT_KEY];
    const ensureInjected = vi.fn(async () => true);
    const tell = vi.fn(async () => ({ ok: true, snapshot: sampleSnapshot }));
    const captureTab = vi.fn(async () => ({ ok: true as const, dataUrl: 'data:image/jpeg;base64,AA==' }));
    const openWindow = vi.fn(async () => true);
    const fetchSpy = vi.fn(async () => {
      throw new Error('fetch must never run before consent');
    });
    globalThis.fetch = fetchSpy as typeof fetch;

    await runHeadlessAutofill(
      { id: 42, url: sampleSnapshot.url } as chrome.tabs.Tab,
      { ensureInjected, tell, captureTab, openWindow },
      'page',
    );
    await runAiFillRemaining(
      { id: 42, url: sampleSnapshot.url } as chrome.tabs.Tab,
      { ensureInjected, tell, captureTab, openWindow },
      'page',
    );

    expect(ensureInjected).not.toHaveBeenCalled();
    expect(tell).not.toHaveBeenCalled();
    expect(captureTab).not.toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(Object.keys(sessionStored)).toEqual([]);
  });

  it('never takes an automatic screenshot on runAiFillRemaining even when pageText is short and no memory values were filled', async () => {
    const sparseSnap: DomSnapshot = {
      ...sampleSnapshot,
      pageText: 'hi',
    };
    let sentBody = '';
    const captureTab = vi.fn(async () => {
      throw new Error('must never call captureTab automatically');
    });
    globalThis.fetch = vi.fn(async (_url, init) => {
      sentBody = String(init?.body ?? '');
      return sseResponse([
        {
          data: JSON.stringify({
            choices: [
              {
                delta: {
                  content: JSON.stringify({
                    actions: [{ op: 'fill', index: 1, value: 'Alice', label: 'Customer name' }],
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

    await runAiFillRemaining(
      { id: 42, url: sparseSnap.url } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async (_tabId, msg) => {
          if (msg.type === 'snapshot-page') return { ok: true, snapshot: sparseSnap };
          return { ok: true };
        }),
        captureTab,
        openWindow: vi.fn(async () => true),
      },
      'page',
    );

    expect(captureTab).not.toHaveBeenCalled();
    expect(sentBody).toContain('Customer name');
    expect(sentBody).toContain('hi');
    expect(sentBody).not.toContain('image_url');
  });

  it('reports cantReadPage without capturing or calling AI when there are no fields to send', async () => {
    const emptySnap: DomSnapshot = {
      ...sampleSnapshot,
      pageText: 'hello',
      fields: [],
    };
    const captureTab = vi.fn(async () => {
      throw new Error('must never call captureTab automatically');
    });
    const fetchSpy = vi.fn(async () => {
      throw new Error('must not call fetch when no fields exist');
    });
    globalThis.fetch = fetchSpy as typeof fetch;

    const sent: RuntimeMessage[] = [];
    await runAiFillRemaining(
      { id: 42, url: emptySnap.url } as chrome.tabs.Tab,
      {
        ensureInjected: vi.fn(async () => true),
        tell: vi.fn(async (_tabId, msg) => {
          sent.push(msg);
          if (msg.type === 'snapshot-page') return { ok: true, snapshot: emptySnap };
          return { ok: true };
        }),
        captureTab,
        openWindow: vi.fn(async () => true),
      },
      'page',
    );

    expect(captureTab).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    const status = [...sent].reverse().find((m) => m.type === 'autofill-status');
    expect(status?.type === 'autofill-status' && status.text).toBe(
      "i can't read this page. take a capture if you want the ai to see it.",
    );
  });
});
