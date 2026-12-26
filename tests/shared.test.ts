import { describe, expect, it, vi } from 'vitest';
import { rehypeHighlightLite } from '~/app/components/highlight';
import { isStaleWorkerBuild } from '~/shared/build-id';
import { isUiLanguage, t, UI_LANGUAGES, UI_TRANSLATIONS, type I18nKey } from '~/shared/i18n';
import {
  base64Bytes,
  fitWithin,
  MAX_EDGE,
  parseDataUrl,
  toDataUrl,
} from '~/shared/image';
import {
  describePage,
  EMPTY_PENDING,
  isFrameMessage,
  isInjectable,
  queuePending,
  FRAME_CHANNEL,
} from '~/shared/protocol';
import {
  clampToViewport,
  coerceGeometry,
  coerceKeys,
  coerceSettings,
  createWindowGeometry,
  DEFAULT_GEOMETRY,
  DEFAULT_SETTINGS,
  KEEP_VISIBLE,
  KEYS_KEY,
  loadKeys,
  loadSettings,
  MAX_PROFILE_CHARS,
  MAX_SIZE,
  MIN_SIZE,
  resizeGeometry,
  saveSettings,
  SETTINGS_KEY,
} from '~/shared/settings';
import {
  clearTabSession,
  coerceTabSession,
  emptyTabSession,
  loadTabSession,
  patchTabSession,
  pruneTabSession,
  tabSessionStorageKey,
} from '~/shared/tab-session';
import { DEFAULT_MODELS } from '~/llm/models';

describe('fitWithin', () => {
  it('leaves an already small image alone', () => {
    expect(fitWithin({ width: 800, height: 600 })).toEqual({ width: 800, height: 600 });
  });

  it('caps the longest edge and keeps the aspect ratio', () => {
    const wide = fitWithin({ width: 3200, height: 1600 });
    expect(wide).toEqual({ width: MAX_EDGE, height: MAX_EDGE / 2 });

    const tall = fitWithin({ width: 1000, height: 4000 });
    expect(tall.height).toBe(MAX_EDGE);
    expect(tall.width).toBe(Math.round(1000 * (MAX_EDGE / 4000)));
  });

  it('honours a custom cap', () => {
    expect(fitWithin({ width: 1000, height: 500 }, 100)).toEqual({ width: 100, height: 50 });
  });

  it('never rounds a dimension away to zero', () => {
    expect(fitWithin({ width: 4000, height: 3 }, 100).height).toBe(1);
  });

  it('survives a zero sized image', () => {
    expect(fitWithin({ width: 0, height: 0 })).toEqual({ width: 0, height: 0 });
  });
});

describe('data urls', () => {
  it('splits media type from payload', () => {
    expect(parseDataUrl('data:image/jpeg;base64,AAAA')).toEqual({
      mediaType: 'image/jpeg',
      base64: 'AAAA',
    });
  });

  it('rejects something that is not a data url', () => {
    expect(parseDataUrl('https://example.com/a.png')).toBeNull();
    expect(parseDataUrl('')).toBeNull();
  });

  it('round trips', () => {
    const url = toDataUrl('image/png', 'iVBORw0KGgo=');
    expect(parseDataUrl(url)).toEqual({ mediaType: 'image/png', base64: 'iVBORw0KGgo=' });
  });
});

describe('base64Bytes', () => {
  it('approximates the decoded size', () => {
    expect(base64Bytes('AAAA')).toBe(3);
    expect(base64Bytes('AAAAAAAA')).toBe(6);
    expect(base64Bytes('AA==')).toBe(1);
    expect(base64Bytes('')).toBe(0);
  });
});

describe('isInjectable', () => {
  it('allows ordinary pages', () => {
    expect(isInjectable('https://en.wikipedia.org/wiki/Cat')).toBe(true);
    expect(isInjectable('http://localhost:5173/')).toBe(true);
    expect(isInjectable('file:///home/me/notes.html')).toBe(true);
  });

  it("refuses chrome's own pages and the web store", () => {
    for (const url of [
      'chrome://extensions',
      'chrome-untrusted://print',
      'devtools://devtools/bundled/inspector.html',
      'about:blank',
      'view-source:https://example.com',
      'chrome-extension://abc/panel.html',
      'https://chromewebstore.google.com/detail/abc',
      'https://chrome.google.com/webstore/category/extensions',
    ]) {
      expect(isInjectable(url), url).toBe(false);
    }
  });

  it('refuses an unknown or missing url', () => {
    expect(isInjectable(undefined)).toBe(false);
    expect(isInjectable('')).toBe(false);
    expect(isInjectable('ftp://example.com')).toBe(false);
  });
});

describe('isFrameMessage', () => {
  it('accepts only messages on our channel', () => {
    expect(isFrameMessage({ channel: FRAME_CHANNEL, type: 'ready' })).toBe(true);
    expect(isFrameMessage({ channel: 'something-else', type: 'ready' })).toBe(false);
    expect(isFrameMessage({ type: 'ready' })).toBe(false);
    expect(isFrameMessage(null)).toBe(false);
    expect(isFrameMessage('ready')).toBe(false);
  });
});

describe('describePage', () => {
  it('prefers the title and falls back to the url', () => {
    expect(describePage('  a cat page ', 'https://example.com')).toBe('a cat page');
    expect(describePage('   ', 'https://example.com')).toBe('https://example.com');
  });

  it('truncates something very long', () => {
    const label = describePage('x'.repeat(200), 'https://example.com');
    expect(label).toHaveLength(78);
    expect(label.endsWith('…')).toBe(true);
  });
});

describe('coerceSettings', () => {
  it('returns the defaults for nothing at all (chrome-ai out of the box)', () => {
    expect(DEFAULT_SETTINGS.provider).toBe('chrome-ai');
    expect(coerceSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(coerceSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(coerceSettings({})).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps valid values', () => {
    const settings = coerceSettings({
      provider: 'google',
      models: { google: 'gemini-4-neon' },
      effort: 'low',
      replyLanguage: 'french',
      accent: '#1c9c9c',
    });
    expect(settings.provider).toBe('google');
    expect(settings.models.google).toBe('gemini-4-neon');
    expect(settings.effort).toBe('low');
    expect(settings.replyLanguage).toBe('french');
    expect(settings.accent).toBe('#1c9c9c');
  });

  it('replaces junk rather than passing it through', () => {
    const settings = coerceSettings({
      provider: 'mistral',
      effort: 'ludicrous',
      models: { anthropic: 42 },
    });
    expect(settings.provider).toBe(DEFAULT_SETTINGS.provider);
    expect(settings.effort).toBe(DEFAULT_SETTINGS.effort);
    expect(settings.models.anthropic).toBe(DEFAULT_MODELS.anthropic);
  });

  it('fills in a model for every provider even when one is stored', () => {
    const settings = coerceSettings({ models: { openai: 'gpt-5.5' } });
    expect(settings.models).toEqual({
      anthropic: DEFAULT_MODELS.anthropic,
      openai: 'gpt-5.5',
      google: DEFAULT_MODELS.google,
      custom: DEFAULT_MODELS.custom,
      'chrome-ai': DEFAULT_MODELS['chrome-ai'],
    });
  });

  it('merges legacy multi-profile settings into one text with active profile first and nothing dropped', () => {
    const legacySingle = coerceSettings({ autofillProfile: 'Name: Alice' });
    expect(legacySingle.autofillProfile).toBe('Name: Alice');
    expect('profiles' in legacySingle).toBe(false);
    expect('activeProfileId' in legacySingle).toBe(false);
    expect(legacySingle.siteCacheEnabled).toBe(true);

    const multi = coerceSettings({
      siteCacheEnabled: false,
      profiles: [
        { id: 'personal', name: 'personal', content: 'Email: p@home.org' },
        { id: 'work', name: 'work', content: 'Email: w@acme.io' },
        { id: 'dup', name: 'dup', content: 'Email: p@home.org' },
        { id: 'notes', name: 'notes', content: 'Tone: brief and polite' },
      ],
      activeProfileId: 'work',
    });
    expect(multi.siteCacheEnabled).toBe(false);
    expect(multi.autofillProfile).toBe(
      'Email: w@acme.io\n\nEmail: p@home.org\n\nTone: brief and polite',
    );
    expect('profiles' in multi).toBe(false);
    expect('activeProfileId' in multi).toBe(false);
  });

  it('coerces fastModels and customBaseUrl safely', () => {
    const valid = coerceSettings({
      provider: 'custom',
      customBaseUrl: 'https://openrouter.ai/api/v1/',
      fastModels: { anthropic: ' claude-haiku-5-5 ', openai: '   ', google: 123 },
    });
    expect(valid.provider).toBe('custom');
    expect(valid.customBaseUrl).toBe('https://openrouter.ai/api/v1');
    expect(valid.fastModels).toEqual({ anthropic: 'claude-haiku-5-5' });

    const invalidUrl = coerceSettings({ customBaseUrl: 'javascript:alert(1)' });
    expect(invalidUrl.customBaseUrl).toBe(DEFAULT_SETTINGS.customBaseUrl);
  });

  it('defaults the reply language to auto and uiLanguage to en, coercing valid locales', () => {
    expect(coerceSettings({}).replyLanguage).toBe('auto');
    expect(coerceSettings({}).uiLanguage).toBe('en');
    for (const entry of UI_LANGUAGES) {
      expect(coerceSettings({ uiLanguage: entry.id }).uiLanguage).toBe(entry.id);
    }
    expect(coerceSettings({ uiLanguage: 'klingon' }).uiLanguage).toBe('en');
    expect(coerceSettings({ uiLanguage: 42 }).uiLanguage).toBe('en');
  });

  it('coerces autofill settings cleanly and caps single profile length', () => {
    const configured = coerceSettings({
      autofillMode: 'auto',
      autofillProfile: 'Alice — engineer',
      trustedInputCdp: true,
    });
    expect(configured.autofillMode).toBe('auto');
    expect(configured.autofillProfile).toBe('Alice — engineer');
    expect(configured.trustedInputCdp).toBe(true);

    const clamped = coerceSettings({
      autofillMode: 'bogus',
      autofillProfile: 'x'.repeat(MAX_PROFILE_CHARS + 500),
      trustedInputCdp: 'true',
    });
    expect(clamped.autofillMode).toBe(DEFAULT_SETTINGS.autofillMode);
    expect(clamped.autofillProfile).toHaveLength(MAX_PROFILE_CHARS);
    expect(clamped.trustedInputCdp).toBe(false);
  });

  it('loads settings saved by the old version without crashing and ignores removed agent keys', async () => {
    const legacy = {
      provider: 'anthropic',
      models: { anthropic: 'claude-sonnet-4-6' },
      theme: 'light',
      accent: '#2563eb',
      autofillMode: 'suggest',
      blockedDomains: ['secret.example.com'],
      agentMode: 'auto',
      agentPageBorder: true,
      agentBorderColor: '#8b5cf6',
      agentHighlightActions: true,
      agentBlockPrivateIps: true,
      agentMaxTurns: 50,
      agentAutoNoticeShown: true,
      agentCustomInstructions: 'be brief',
      siteRules: { 'example.com': { rule: 'allow', setAt: '2026-01-01T00:00:00Z' } },
    };

    const coerced = coerceSettings(legacy) as unknown as Record<string, unknown>;
    expect(coerced.provider).toBe('anthropic');
    expect(coerced.theme).toBe('light');
    expect(coerced.accent).toBe('#2563eb');
    expect(coerced.blockedDomains).toEqual(['secret.example.com']);
    for (const removedKey of [
      'agentMode',
      'agentPageBorder',
      'agentBorderColor',
      'agentHighlightActions',
      'agentBlockPrivateIps',
      'agentMaxTurns',
      'agentAutoNoticeShown',
      'agentCustomInstructions',
      'siteRules',
    ]) {
      expect(Object.prototype.hasOwnProperty.call(coerced, removedKey), removedKey).toBe(false);
    }

    expect(coerceSettings({ theme: 'neon' }).theme).toBe('dark');

    const originalChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async () => ({ [SETTINGS_KEY]: legacy })),
          set: vi.fn(async () => {}),
        },
        onChanged: { addListener: vi.fn() },
      },
    };
    try {
      const loaded = await loadSettings();
      expect(loaded.provider).toBe('anthropic');
      expect(loaded.theme).toBe('light');
      expect('siteRules' in loaded).toBe(false);
    } finally {
      (globalThis as { chrome?: unknown }).chrome = originalChrome;
    }
  });
});

describe('coerceKeys', () => {
  it('trims and blanks what is missing', () => {
    expect(coerceKeys({ anthropic: '  sk-ant-x  ', openai: 7 })).toEqual({
      anthropic: 'sk-ant-x',
      openai: '',
      google: '',
      custom: '',
      'chrome-ai': '',
    });
    expect(coerceKeys(undefined)).toEqual({
      anthropic: '',
      openai: '',
      google: '',
      custom: '',
      'chrome-ai': '',
    });
  });
});

describe('coerceGeometry', () => {
  it('returns the defaults for nothing', () => {
    expect(coerceGeometry(undefined)).toEqual(DEFAULT_GEOMETRY);
  });

  it('refuses to shrink or grow the window past min and max bounds', () => {
    const tooSmall = coerceGeometry({ width: 10, height: 10 });
    expect(tooSmall.width).toBe(MIN_SIZE.width);
    expect(tooSmall.height).toBe(MIN_SIZE.height);

    const tooLarge = coerceGeometry({ width: 4000, height: 4000 });
    expect(tooLarge.width).toBe(MAX_SIZE.width);
    expect(tooLarge.height).toBe(MAX_SIZE.height);
  });

  it('always restores old saved window opacity back to 1', () => {
    expect(coerceGeometry({ opacity: 0 }).opacity).toBe(1);
    expect(coerceGeometry({ opacity: 0.2 }).opacity).toBe(1);
    expect(coerceGeometry({ opacity: 0.35 }).opacity).toBe(1);
    expect(coerceGeometry({ opacity: 4 }).opacity).toBe(1);
  });

  it('ignores values that are not finite numbers', () => {
    const geometry = coerceGeometry({ x: Number.NaN, y: 'top', width: Infinity });
    expect(geometry.x).toBe(DEFAULT_GEOMETRY.x);
    expect(geometry.y).toBe(DEFAULT_GEOMETRY.y);
    expect(geometry.width).toBe(DEFAULT_GEOMETRY.width);
  });

  it('keeps a negative x, so a window dragged off the left edge comes back', () => {
    expect(coerceGeometry({ x: -40 }).x).toBe(-40);
  });
});

describe('queuePending', () => {
  it('keeps work that arrived before the ui was listening', () => {
    const pending = queuePending(EMPTY_PENDING, { commands: ['capture'] });
    expect(pending.commands).toEqual(['capture']);
  });

  it('preserves the order of different commands', () => {
    let pending = queuePending(EMPTY_PENDING, { commands: ['capture'] });
    pending = queuePending(pending, { commands: ['autofill-page'] });
    expect(pending.commands).toEqual(['capture', 'autofill-page']);
  });

  it('collapses a shortcut pressed twice in a row into one action', () => {
    let pending = queuePending(EMPTY_PENDING, { commands: ['autofill-page'] });
    pending = queuePending(pending, { commands: ['autofill-page'] });
    expect(pending.commands).toEqual(['autofill-page']);
  });

  it('allows the same command again once something else came between', () => {
    let pending = queuePending(EMPTY_PENDING, { commands: ['capture'] });
    pending = queuePending(pending, { commands: ['autofill-page'] });
    pending = queuePending(pending, { commands: ['capture'] });
    expect(pending.commands).toEqual(['capture', 'autofill-page', 'capture']);
  });

  it('does not grow without bound', () => {
    let pending = EMPTY_PENDING;
    for (let i = 0; i < 20; i += 1) {
      pending = queuePending(pending, { commands: [i % 2 ? 'autofill-page' : 'capture'] });
    }
    expect(pending.commands).toHaveLength(4);
  });

  it('carries a quote and keeps the most recent one', () => {
    const first = queuePending(EMPTY_PENDING, {
      quote: { text: 'one', pageTitle: 'a', pageUrl: 'https://a' },
    });
    expect(first.quote?.text).toBe('one');

    const second = queuePending(first, {
      quote: { text: 'two', pageTitle: 'b', pageUrl: 'https://b' },
    });
    expect(second.quote?.text).toBe('two');
  });

  it('keeps an existing quote when only a command is added', () => {
    const withQuote = queuePending(EMPTY_PENDING, {
      quote: { text: 'one', pageTitle: 'a', pageUrl: 'https://a' },
    });
    expect(queuePending(withQuote, { commands: ['autofill-page'] }).quote?.text).toBe('one');
  });

  it('never mutates what it was given', () => {
    const before = queuePending(EMPTY_PENDING, { commands: ['capture'] });
    queuePending(before, { commands: ['autofill-page'] });
    expect(before.commands).toEqual(['capture']);
    expect(EMPTY_PENDING.commands).toEqual([]);
  });
});

describe('clampToViewport', () => {
  const viewport = { width: 1280, height: 800 };
  const base = { ...DEFAULT_GEOMETRY, x: 100, y: 100, width: 420, height: 560 };

  it('leaves a window that already fits alone', () => {
    expect(clampToViewport(base, viewport)).toEqual(base);
  });

  it('caps a large window at MAX_SIZE and shrinks to fit smaller viewports', () => {
    const fitted = clampToViewport({ ...base, width: 4000, height: 4000 }, viewport);
    expect(fitted.width).toBe(MAX_SIZE.width);
    expect(fitted.height).toBe(MAX_SIZE.height);

    const tight = clampToViewport({ ...base, width: 520, height: 700 }, { width: 400, height: 500 });
    expect(tight.width).toBe(400);
    expect(tight.height).toBe(500);
  });

  it('lets the window hang off an edge but keeps a grabbable strip', () => {
    const offRight = clampToViewport({ ...base, x: 5000 }, viewport);
    expect(offRight.x).toBe(viewport.width - KEEP_VISIBLE);

    const offLeft = clampToViewport({ ...base, x: -5000 }, viewport);
    expect(offLeft.x).toBe(KEEP_VISIBLE - base.width);
    expect(offLeft.x + base.width).toBe(KEEP_VISIBLE);
  });

  it('never lets the title bar go above the top edge', () => {
    expect(clampToViewport({ ...base, y: -200 }, viewport).y).toBe(0);
  });

  it('keeps the title bar reachable at the bottom', () => {
    expect(clampToViewport({ ...base, y: 5000 }, viewport).y).toBe(viewport.height - 32);
  });

  it('survives a viewport smaller than the minimum window', () => {
    // the window stops shrinking at the minimum and simply overflows, but the
    // title bar still has its 32px on screen.
    const tiny = clampToViewport(base, { width: 120, height: 90 });
    expect(tiny.width).toBe(MIN_SIZE.width);
    expect(tiny.height).toBe(MIN_SIZE.height);
    expect(tiny.y).toBe(90 - 32);
    expect(tiny.x).toBe(120 - KEEP_VISIBLE);
  });

  it('leaves opacity untouched', () => {
    expect(clampToViewport({ ...base, opacity: 0.4 }, viewport).opacity).toBe(0.4);
  });
});

describe('resizeGeometry', () => {
  const viewport = { width: 1280, height: 800 };
  const base = { x: 200, y: 120, width: 460, height: 620, opacity: 1 };

  it('clamps se growth at MAX_SIZE and shrinking at MIN_SIZE', () => {
    const grown = resizeGeometry(base, 'se', 500, 500, viewport);
    expect(grown.width).toBe(MAX_SIZE.width);
    expect(grown.height).toBe(MAX_SIZE.height);
    expect(grown.x).toBe(base.x);
    expect(grown.y).toBe(base.y);

    const shrunk = resizeGeometry(base, 'se', -500, -500, viewport);
    expect(shrunk.width).toBe(MIN_SIZE.width);
    expect(shrunk.height).toBe(MIN_SIZE.height);
  });

  it('anchors opposite right and bottom edges during west and north resizing', () => {
    const fromWest = resizeGeometry(base, 'w', -40, 0, viewport);
    expect(fromWest.width).toBe(500);
    expect(fromWest.x + fromWest.width).toBe(base.x + base.width);

    const westClamped = resizeGeometry(base, 'w', 400, 0, viewport);
    expect(westClamped.width).toBe(MIN_SIZE.width);
    expect(westClamped.x + westClamped.width).toBe(base.x + base.width);

    const fromNorth = resizeGeometry(base, 'n', 0, -50, viewport);
    expect(fromNorth.height).toBe(670);
    expect(fromNorth.y + fromNorth.height).toBe(base.y + base.height);

    const northTopClamped = resizeGeometry({ ...base, y: 40, height: 500 }, 'n', 0, -200, viewport);
    expect(northTopClamped.y).toBe(0);
    expect(northTopClamped.height).toBe(540);
  });
});

describe('settings & keys L1 storage cache', () => {
  it('caches repeated reads with singleflight and invalidates on save and onChanged', async () => {
    const originalChrome = (globalThis as { chrome?: unknown }).chrome;
    const listeners: ((changes: Record<string, unknown>, area: string) => void)[] = [];
    const backing: Record<string, unknown> = {
      [SETTINGS_KEY]: { ...DEFAULT_SETTINGS, accent: '#1c9c9c' },
      [KEYS_KEY]: { openai: 'sk-initial' },
    };
    const getSpy = vi.fn(async (key: string) => ({ [key]: backing[key] }));
    const setSpy = vi.fn(async (items: Record<string, unknown>) => {
      Object.assign(backing, items);
    });
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: { get: getSpy, set: setSpy },
        onChanged: {
          addListener: (fn: (changes: Record<string, unknown>, area: string) => void) => {
            listeners.push(fn);
          },
        },
      },
    };

    try {
      // concurrent cold reads coalesce into a single storage IPC call
      const [s1, s2] = await Promise.all([loadSettings(), loadSettings()]);
      expect(getSpy).toHaveBeenCalledTimes(1);
      expect(s1.accent).toBe('#1c9c9c');
      expect(s2.accent).toBe('#1c9c9c');

      // mutating the returned clone never corrupts L1
      s1.accent = '#000000';
      const s3 = await loadSettings();
      expect(s3.accent).toBe('#1c9c9c');
      expect(getSpy).toHaveBeenCalledTimes(1);

      // saveSettings updates L1 immediately without another read
      await saveSettings({ ...s3, accent: '#2563eb' });
      const s4 = await loadSettings();
      expect(s4.accent).toBe('#2563eb');
      expect(getSpy).toHaveBeenCalledTimes(1);

      // cross-context chrome.storage.onChanged invalidates L1 cleanly
      backing[SETTINGS_KEY] = { ...DEFAULT_SETTINGS, accent: '#16a34a' };
      for (const fn of listeners) fn({ [SETTINGS_KEY]: {} }, 'local');
      const s5 = await loadSettings();
      expect(s5.accent).toBe('#16a34a');
      expect(getSpy).toHaveBeenCalledTimes(2);

      // keys share the same L1 invalidation guarantees
      const k1 = await loadKeys();
      const k2 = await loadKeys();
      expect(k1.openai).toBe('sk-initial');
      expect(k2.openai).toBe('sk-initial');
      expect(getSpy).toHaveBeenCalledTimes(3);
    } finally {
      (globalThis as { chrome?: unknown }).chrome = originalChrome;
    }
  });
});

describe('ui i18n catalog (9 humanized languages)', () => {
  it('supports all 9 languages with identical keys, non-empty strings, and zero em-dash slop', () => {
    expect(UI_LANGUAGES.map((entry) => entry.id)).toEqual([
      'en',
      'fr',
      'es',
      'de',
      'it',
      'pt',
      'ja',
      'ko',
      'zh',
    ]);
    const enKeys = Object.keys(UI_TRANSLATIONS.en).sort();
    expect(enKeys.length).toBeGreaterThan(100);

    for (const entry of UI_LANGUAGES) {
      expect(isUiLanguage(entry.id)).toBe(true);
      const dict = UI_TRANSLATIONS[entry.id];
      expect(Object.keys(dict).sort(), `${entry.id} key parity`).toEqual(enKeys);
      for (const [key, value] of Object.entries(dict)) {
        expect(value.trim().length, `${entry.id}.${key} non-empty`).toBeGreaterThan(0);
        expect(value, `${entry.id}.${key} no em-dash`).not.toContain('—');
      }
    }
  });

  it('interpolates variables and falls back to english for unknown locales', () => {
    expect(t('fr', 'bar.apply', { count: 4 })).toBe('remplir 4');
    expect(t('ja', 'bar.apply', { count: 2 })).toBe('2件を入力');
    expect(t('ko', 'tab.settings')).toBe('설정');
    expect(t('zh', 'tab.chat')).toBe('聊天');
    expect(t('en', 'tab.chat')).toBe('chat');
    expect(t('unknown-locale', 'chat.run')).toBe('ask');
    expect(isUiLanguage('xx')).toBe(false);
    const key: I18nKey = 'settings.uiLanguage';
    expect(t('es', key)).toBe('idioma de la interfaz');
  });
});

describe('per-tab session persistence', () => {
  it('coerces malformed payloads safely and bounds image payloads without dropping text', () => {
    expect(coerceTabSession(null)).toEqual(emptyTabSession());
    expect(coerceTabSession({ tab: 'bogus', solve: { mode: 'invalid' } }).tab).toBe('chat');
    expect(coerceTabSession({ tab: 'solve' }).tab).toBe('chat');
    expect(coerceTabSession({ tab: 'agent' }).tab).toBe('chat');
    expect(tabSessionStorageKey(42)).toBe('tab-session:42');
    expect(tabSessionStorageKey(null)).toBe('tab-session:standalone');

    const bigShot = {
      dataUrl: `data:image/jpeg;base64,${'A'.repeat(200)}`,
      base64: 'A'.repeat(200),
    };
    const state = coerceTabSession({
      tab: 'chat',
      solve: {
        entries: [
          { id: 1, role: 'user', text: 'solve page' },
          { id: 2, role: 'assistant', text: 'answer 42' },
        ],
        answer: 'answer 42',
        note: 'draft note',
        mode: 'autofill',
        activeAutofillScope: 'page',
        nextActions: ['fix field 2'],
        hydratedAutofillAt: 12345,
      },
      chat: {
        entries: [
          { id: 1, role: 'user', text: 'old image msg', shots: [bigShot] },
          { id: 2, role: 'user', text: 'new image msg', shots: [bigShot] },
        ],
        draft: 'follow up draft',
      },
    });

    // Budget big enough for exactly one shot: keeps the newest chat entry's image, drops the older one, keeps all text.
    const pruned = pruneTabSession(state, 500);
    expect(pruned.tab).toBe('chat');
    expect(pruned.solve.entries).toHaveLength(2);
    expect(pruned.solve.note).toBe('draft note');
    expect(pruned.chat.entries).toHaveLength(2);
    expect(pruned.chat.entries[0]?.text).toBe('old image msg');
    expect(pruned.chat.entries[0]?.shots).toHaveLength(0);
    expect(pruned.chat.entries[1]?.shots).toHaveLength(1);
    expect(pruned.chat.draft).toBe('follow up draft');
  });

  it('persists, reloads, isolates per tabId, falls back to text-only on quota error, and clears cleanly', async () => {
    const originalChrome = (globalThis as { chrome?: unknown }).chrome;
    const backing = new Map<string, unknown>();
    let failNextLargeSet = false;
    const sessionArea = {
      get: vi.fn(async (keys: string | string[]) => {
        const list = Array.isArray(keys) ? keys : [keys];
        const out: Record<string, unknown> = {};
        for (const k of list) {
          if (backing.has(k)) out[k] = backing.get(k);
        }
        return out;
      }),
      set: vi.fn(async (items: Record<string, unknown>) => {
        if (failNextLargeSet && JSON.stringify(items).length > 500) {
          failNextLargeSet = false;
          throw new Error('QUOTA_BYTES exceeded');
        }
        for (const [k, v] of Object.entries(items)) backing.set(k, v);
      }),
      remove: vi.fn(async (keys: string | string[]) => {
        for (const k of Array.isArray(keys) ? keys : [keys]) backing.delete(k);
      }),
    };
    (globalThis as { chrome?: unknown }).chrome = { storage: { session: sessionArea } };

    try {
      await patchTabSession(101, {
        tab: 'chat',
        solve: {
          entries: [{ id: 1, role: 'user', text: 'solve tab 101' }],
          answer: 'answer 101',
          note: 'pending note',
        },
        chat: {
          entries: [{ id: 1, role: 'user', text: 'chat tab 101', shots: [] }],
          draft: 'still typing...',
        },
      });
      await patchTabSession(202, {
        tab: 'settings',
        solve: { note: 'tab 202 note' },
      });

      const reloaded101 = await loadTabSession(101);
      const reloaded202 = await loadTabSession(202);
      expect(reloaded101.tab).toBe('chat');
      expect(reloaded101.solve.answer).toBe('answer 101');
      expect(reloaded101.solve.note).toBe('pending note');
      expect(reloaded101.chat.entries[0]?.text).toBe('chat tab 101');
      expect(reloaded101.chat.draft).toBe('still typing...');
      expect(reloaded202.tab).toBe('settings');
      expect(reloaded202.solve.note).toBe('tab 202 note');
      expect(reloaded202.chat.entries).toEqual([]);

      // Quota failure with an image falls back to text-only seamlessly.
      failNextLargeSet = true;
      await patchTabSession(101, {
        chat: {
          entries: [
            {
              id: 2,
              role: 'user',
              text: 'text survives quota',
              shots: [{ dataUrl: `data:image/jpeg;base64,${'B'.repeat(800)}`, base64: 'B'.repeat(800) }],
            },
          ],
        },
      });
      const afterQuota = await loadTabSession(101);
      expect(afterQuota.chat.entries[0]?.text).toBe('text survives quota');
      expect(afterQuota.chat.entries[0]?.shots).toHaveLength(0);

      await clearTabSession(101);
      const afterClear = await loadTabSession(101);
      expect(afterClear.tab).toBe('chat');
      expect(afterClear.solve.entries).toEqual([]);
      expect(afterClear.chat.entries).toEqual([]);
      // Tab 202 unaffected by clearing Tab 101
      expect((await loadTabSession(202)).tab).toBe('settings');
    } finally {
      (globalThis as { chrome?: unknown }).chrome = originalChrome;
    }
  });
});

describe('rehypeHighlightLite LRU cache', () => {
  it('returns isolated highlighted HAST clones on repeated renders without cross-mutation', () => {
    const makeTree = () =>
      ({
        type: 'root',
        children: [
          {
            type: 'element',
            tagName: 'pre',
            properties: {},
            children: [
              {
                type: 'element',
                tagName: 'code',
                properties: { className: ['language-javascript'] },
                children: [{ type: 'text', value: 'const answer = 42;\nreturn answer;' }],
              },
            ],
          },
        ],
      }) as Parameters<ReturnType<typeof rehypeHighlightLite>>[0];

    const transform = rehypeHighlightLite();
    const first = makeTree();
    const second = makeTree();
    transform(first);
    transform(second);

    const firstCode = (first.children[0] as { children: { properties: { className: string[] }; children: unknown[] }[] }).children[0]!;
    const secondCode = (second.children[0] as { children: { properties: { className: string[] }; children: unknown[] }[] }).children[0]!;
    expect(firstCode.properties.className).toContain('hljs');
    expect(secondCode.properties.className).toContain('hljs');
    expect(secondCode.children).toEqual(firstCode.children);
    expect(secondCode.children).not.toBe(firstCode.children);
  });
});

describe('isStaleWorkerBuild', () => {
  it('flags mismatched worker build ids only for real stamped builds', () => {
    expect(isStaleWorkerBuild('dev', undefined)).toBe(false);
    expect(isStaleWorkerBuild('123', '123')).toBe(false);
    expect(isStaleWorkerBuild('123', undefined)).toBe(true);
    expect(isStaleWorkerBuild('123', '122')).toBe(true);
  });
});

describe('tab session write serialization & clear safety', () => {
  it('prevents an in-flight patchTabSession from resurrecting clearTabSession', async () => {
    const originalChrome = (globalThis as { chrome?: unknown }).chrome;
    const backing = new Map<string, unknown>();
    let releaseFirstWrite: () => void = () => {};
    let firstWrite = true;

    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        session: {
          get: vi.fn(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            const out: Record<string, unknown> = {};
            for (const k of list) {
              if (backing.has(k)) out[k] = backing.get(k);
            }
            return out;
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            if (firstWrite && tabSessionStorageKey(555) in items) {
              firstWrite = false;
              await new Promise<void>((resolve) => {
                releaseFirstWrite = resolve;
              });
            }
            for (const [k, v] of Object.entries(items)) backing.set(k, v);
          }),
          remove: vi.fn(async (keys: string | string[]) => {
            for (const k of Array.isArray(keys) ? keys : [keys]) backing.delete(k);
          }),
        },
      },
    };

    try {
      const p1 = patchTabSession(555, { tab: 'chat', solve: { note: 'first' } });
      await new Promise((r) => setTimeout(r, 0));
      const p2 = patchTabSession(555, { solve: { note: 'second' } });
      const clr = clearTabSession(555);
      releaseFirstWrite();
      await Promise.all([p1, p2, clr]);

      const reloaded = await loadTabSession(555);
      expect(reloaded.tab).toBe('chat');
      expect(reloaded.solve.note).toBe('');
      expect(backing.has(tabSessionStorageKey(555))).toBe(false);
    } finally {
      (globalThis as { chrome?: unknown }).chrome = originalChrome;
    }
  });
});

describe('createWindowGeometry', () => {
  it('keeps chosen size when chrome shrinks and grows, saving nothing in between', () => {
    const saved: unknown[] = [];
    const geom = createWindowGeometry(
      { x: 24, y: 24, width: 460, height: 620, opacity: 1 },
      (preferred) => saved.push(preferred),
    );

    geom.hydrate({ x: 24, y: 24, width: 460, height: 620, opacity: 1 }, { width: 1280, height: 860 });
    expect(geom.displayed).toEqual({ x: 24, y: 24, width: 460, height: 620, opacity: 1 });
    expect(geom.preferred).toEqual({ x: 24, y: 24, width: 460, height: 620, opacity: 1 });
    expect(saved).toHaveLength(0);

    // chrome shrinks to 420 px tall: display fits, preferred stays 460x620, nothing saved
    geom.fit({ width: 1280, height: 420 });
    expect(geom.displayed.height).toBe(420);
    expect(geom.displayed.width).toBe(460);
    expect(geom.preferred.height).toBe(620);
    expect(geom.preferred.width).toBe(460);
    expect(saved).toHaveLength(0);

    // chrome gets tall again: window comes back to 460x620, nothing saved
    geom.fit({ width: 1280, height: 860 });
    expect(geom.displayed).toEqual({ x: 24, y: 24, width: 460, height: 620, opacity: 1 });
    expect(geom.preferred).toEqual({ x: 24, y: 24, width: 460, height: 620, opacity: 1 });
    expect(saved).toHaveLength(0);
  });

  it('changes only position when moving while chrome is small, preserving chosen size', () => {
    const saved: { x: number; y: number; width: number; height: number; opacity: number }[] = [];
    const geom = createWindowGeometry(
      { x: 24, y: 24, width: 460, height: 620, opacity: 1 },
      (preferred) => saved.push(preferred),
    );

    geom.fit({ width: 1280, height: 420 });
    expect(geom.displayed.height).toBe(420);

    geom.moveTo(140, 0, { width: 1280, height: 420 });
    geom.commit();

    expect(saved).toHaveLength(1);
    expect(saved[0]).toEqual({ x: 140, y: 0, width: 460, height: 620, opacity: 1 });
    expect(geom.displayed).toEqual({ x: 140, y: 0, width: 460, height: 420, opacity: 1 });

    // when chrome gets tall again, moved position and original size are both kept
    geom.fit({ width: 1280, height: 860 });
    expect(geom.displayed).toEqual({ x: 140, y: 0, width: 460, height: 620, opacity: 1 });
  });

  it('updates preferred size and saves only on a real resize', () => {
    const saved: { x: number; y: number; width: number; height: number; opacity: number }[] = [];
    const geom = createWindowGeometry(
      { x: 24, y: 24, width: 460, height: 620, opacity: 1 },
      (preferred) => saved.push(preferred),
    );

    const next = resizeGeometry(geom.displayed, 'se', -60, -100, { width: 1280, height: 860 });
    geom.resizeTo(next, { width: 1280, height: 860 });
    geom.commit();

    expect(saved).toHaveLength(1);
    expect(saved[0]).toEqual({ x: 24, y: 24, width: 400, height: 520, opacity: 1 });
    expect(geom.preferred).toEqual({ x: 24, y: 24, width: 400, height: 520, opacity: 1 });
    expect(geom.displayed).toEqual({ x: 24, y: 24, width: 400, height: 520, opacity: 1 });
  });
});
