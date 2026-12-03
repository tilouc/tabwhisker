import { describe, expect, it } from 'vitest';
import {
  ACCENT_PRESETS,
  accentTokens,
  contrast,
  hexToRgb,
  luminance,
  mix,
  normalizeHex,
  readableInk,
  rgbToHex,
  withAlpha,
} from '~/shared/accent';

describe('normalizeHex', () => {
  it('accepts the forms a person actually types', () => {
    expect(normalizeHex('#dd2f7f')).toBe('#dd2f7f');
    expect(normalizeHex('DD2F7F')).toBe('#dd2f7f');
    expect(normalizeHex(' #d2f ')).toBe('#dd22ff');
  });

  it('rejects anything else', () => {
    for (const bad of ['', 'magenta', '#12345', '#gg0000', '#dd2f7f80']) {
      expect(normalizeHex(bad)).toBeNull();
    }
  });
});

describe('rgb conversion', () => {
  it('round trips', () => {
    expect(hexToRgb('#dd2f7f')).toEqual({ r: 221, g: 47, b: 127 });
    expect(rgbToHex({ r: 221, g: 47, b: 127 })).toBe('#dd2f7f');
  });

  it('clamps out-of-range channels rather than producing junk', () => {
    expect(rgbToHex({ r: -40, g: 300, b: 12.6 })).toBe('#00ff0d');
  });
});

describe('luminance and contrast', () => {
  it('anchors at the two extremes', () => {
    expect(luminance('#000000')).toBe(0);
    expect(luminance('#ffffff')).toBeCloseTo(1, 10);
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 10);
    expect(contrast('#dd2f7f', '#dd2f7f')).toBeCloseTo(1, 10);
  });

  it('is symmetric', () => {
    expect(contrast('#123c48', '#e4e4e7')).toBeCloseTo(contrast('#e4e4e7', '#123c48'), 10);
  });
});

describe('mix', () => {
  it('interpolates between the ends', () => {
    expect(mix('#000000', '#ffffff', 0)).toBe('#000000');
    expect(mix('#000000', '#ffffff', 1)).toBe('#ffffff');
    expect(mix('#000000', '#ffffff', 0.5)).toBe('#808080');
  });

  it('clamps the amount', () => {
    expect(mix('#000000', '#ffffff', -3)).toBe('#000000');
    expect(mix('#000000', '#ffffff', 9)).toBe('#ffffff');
  });
});

describe('withAlpha', () => {
  it('produces the eight digit css form', () => {
    expect(withAlpha('#dd2f7f', 1)).toBe('#dd2f7fff');
    expect(withAlpha('#dd2f7f', 0)).toBe('#dd2f7f00');
    expect(withAlpha('#dd2f7f', 0.22)).toBe('#dd2f7f38');
  });
});

describe('readableInk', () => {
  it('picks white on dark accents and near-black on light ones', () => {
    expect(readableInk('#123c48')).toBe('#ffffff');
    expect(readableInk('#8fcf3f')).toBe('#0b0b0e');
    expect(readableInk('#e0952c')).toBe('#0b0b0e');
  });

  it('clears 4:1 on every preset accent', () => {
    for (const { hex } of ACCENT_PRESETS) {
      expect(contrast(hex, readableInk(hex)), hex).toBeGreaterThanOrEqual(4);
    }
  });

  it('keeps white on the saturated mid-tones, where the two are near tied', () => {
    // magenta scores 4.39 against white and 4.48 against near-black; the bias
    // breaks that tie the way a designer would.
    expect(readableInk('#dd2f7f')).toBe('#ffffff');
    expect(readableInk('#8b5cf6')).toBe('#ffffff');
  });
});

describe('accentTokens', () => {
  it('derives a visible hover in both directions', () => {
    const dark = accentTokens('#123c48');
    expect(luminance(dark.accentHover)).toBeGreaterThan(luminance(dark.accent));

    const light = accentTokens('#8fcf3f');
    expect(luminance(light.accentHover)).toBeLessThan(luminance(light.accent));
  });

  it('falls back to the default accent when the input is not a colour', () => {
    expect(accentTokens('not a colour').accent).toBe('#dd2f7f');
    expect(accentTokens('', '#1c9c9c').accent).toBe('#1c9c9c');
  });

  it('returns a translucent wash and a legible ink', () => {
    const tokens = accentTokens('#dd2f7f');
    expect(tokens.accentSoft).toMatch(/^#dd2f7f[0-9a-f]{2}$/);
    expect(tokens.accentInk).toBe('#ffffff');
  });
});
