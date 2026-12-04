import { describe, expect, it } from 'vitest';
import { base64Bytes, fitWithin, MAX_EDGE, parseDataUrl, toDataUrl } from '~/shared/image';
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
  DEFAULT_GEOMETRY,
  DEFAULT_SETTINGS,
  KEEP_VISIBLE,
  MIN_OPACITY,
  MIN_SIZE,
} from '~/shared/settings';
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
  it('returns the defaults for nothing at all', () => {
    expect(coerceSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(coerceSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(coerceSettings({})).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps valid values', () => {
    const settings = coerceSettings({
      provider: 'google',
      models: { google: 'gemini-4-neon' },
      effort: 'low',
      codeLanguage: 'rust',
      replyLanguage: 'french',
      accent: '#1c9c9c',
    });
    expect(settings.provider).toBe('google');
    expect(settings.models.google).toBe('gemini-4-neon');
    expect(settings.effort).toBe('low');
    expect(settings.codeLanguage).toBe('rust');
    expect(settings.replyLanguage).toBe('french');
    expect(settings.accent).toBe('#1c9c9c');
  });

  it('replaces junk rather than passing it through', () => {
    const settings = coerceSettings({
      provider: 'mistral',
      effort: 'ludicrous',
      models: { anthropic: 42 },
      codeLanguage: '',
    });
    expect(settings.provider).toBe(DEFAULT_SETTINGS.provider);
    expect(settings.effort).toBe(DEFAULT_SETTINGS.effort);
    expect(settings.models.anthropic).toBe(DEFAULT_MODELS.anthropic);
    expect(settings.codeLanguage).toBe(DEFAULT_SETTINGS.codeLanguage);
  });

  it('fills in a model for every provider even when one is stored', () => {
    const settings = coerceSettings({ models: { openai: 'gpt-5.5' } });
    expect(settings.models).toEqual({
      anthropic: DEFAULT_MODELS.anthropic,
      openai: 'gpt-5.5',
      google: DEFAULT_MODELS.google,
    });
  });

  it('defaults the reply language to auto', () => {
    expect(coerceSettings({}).replyLanguage).toBe('auto');
  });

  it('coerces autofill settings and allows exact 0% transparent border opacity', () => {
    const transparent = coerceSettings({
      autofillMode: 'auto',
      autofillOverlayOpacity: 0,
      autofillTabToAccept: false,
      autoCapture: false,
      autofillFastMode: false,
      autofillProfile: 'Alice — engineer',
      trustedInputCdp: true,
    });
    expect(transparent.autofillMode).toBe('auto');
    expect(transparent.autofillOverlayOpacity).toBe(0);
    expect(transparent.autofillTabToAccept).toBe(false);
    expect(transparent.autoCapture).toBe(false);
    expect(transparent.autofillFastMode).toBe(false);
    expect(transparent.autofillProfile).toBe('Alice — engineer');
    expect(transparent.trustedInputCdp).toBe(true);

    const clamped = coerceSettings({
      autofillMode: 'bogus',
      autofillOverlayOpacity: 4.5,
      autofillTabToAccept: 'yes',
      autoCapture: 1,
      autofillFastMode: 'fast',
      autofillProfile: 'x'.repeat(2500),
      trustedInputCdp: 'true',
    });
    expect(clamped.autofillMode).toBe(DEFAULT_SETTINGS.autofillMode);
    expect(clamped.autofillOverlayOpacity).toBe(1);
    expect(clamped.autofillTabToAccept).toBe(DEFAULT_SETTINGS.autofillTabToAccept);
    expect(clamped.autoCapture).toBe(DEFAULT_SETTINGS.autoCapture);
    expect(clamped.autofillFastMode).toBe(DEFAULT_SETTINGS.autofillFastMode);
    expect(clamped.autofillProfile).toHaveLength(2000);
    expect(clamped.trustedInputCdp).toBe(false);

    expect(coerceSettings({ autofillOverlayOpacity: -2 }).autofillOverlayOpacity).toBe(0);
  });
});

describe('coerceKeys', () => {
  it('trims and blanks what is missing', () => {
    expect(coerceKeys({ anthropic: '  sk-ant-x  ', openai: 7 })).toEqual({
      anthropic: 'sk-ant-x',
      openai: '',
      google: '',
    });
    expect(coerceKeys(undefined)).toEqual({ anthropic: '', openai: '', google: '' });
  });
});

describe('coerceGeometry', () => {
  it('returns the defaults for nothing', () => {
    expect(coerceGeometry(undefined)).toEqual(DEFAULT_GEOMETRY);
  });

  it('refuses to shrink the window below usable', () => {
    const geometry = coerceGeometry({ width: 10, height: 10 });
    expect(geometry.width).toBe(MIN_SIZE.width);
    expect(geometry.height).toBe(MIN_SIZE.height);
  });

  it('clamps opacity into the visible range', () => {
    expect(coerceGeometry({ opacity: 0 }).opacity).toBe(MIN_OPACITY);
    expect(coerceGeometry({ opacity: 4 }).opacity).toBe(1);
    expect(coerceGeometry({ opacity: 0.35 }).opacity).toBe(0.35);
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
    pending = queuePending(pending, { commands: ['solve'] });
    expect(pending.commands).toEqual(['capture', 'solve']);
  });

  it('collapses a shortcut pressed twice in a row into one action', () => {
    let pending = queuePending(EMPTY_PENDING, { commands: ['solve'] });
    pending = queuePending(pending, { commands: ['solve'] });
    expect(pending.commands).toEqual(['solve']);
  });

  it('allows the same command again once something else came between', () => {
    let pending = queuePending(EMPTY_PENDING, { commands: ['capture'] });
    pending = queuePending(pending, { commands: ['solve'] });
    pending = queuePending(pending, { commands: ['capture'] });
    expect(pending.commands).toEqual(['capture', 'solve', 'capture']);
  });

  it('does not grow without bound', () => {
    let pending = EMPTY_PENDING;
    for (let i = 0; i < 20; i += 1) {
      pending = queuePending(pending, { commands: [i % 2 ? 'solve' : 'capture'] });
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
    expect(queuePending(withQuote, { commands: ['solve'] }).quote?.text).toBe('one');
  });

  it('never mutates what it was given', () => {
    const before = queuePending(EMPTY_PENDING, { commands: ['capture'] });
    queuePending(before, { commands: ['solve'] });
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

  it('shrinks a window larger than the viewport', () => {
    const fitted = clampToViewport({ ...base, width: 4000, height: 4000 }, viewport);
    expect(fitted.width).toBe(1280);
    expect(fitted.height).toBe(800);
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
