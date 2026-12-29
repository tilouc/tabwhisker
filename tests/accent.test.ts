import { describe, expect, it } from 'vitest';
import {
  ACCENT_PRESETS,
  accentTokens,
  contrast,
  DEFAULT_ACCENT,
  hexToRgb,
  HLJS_TOKENS,
  luminance,
  mix,
  normalizeHex,
  readableInk,
  rgbToHex,
  themePalette,
  STATUS_TOKENS,
  windowPalette,
  withAlpha,
} from '~/shared/accent';

describe('normalizeHex', () => {
  it('accepts the forms a person actually types', () => {
    expect(normalizeHex('#d42675')).toBe('#d42675');
    expect(normalizeHex('D42675')).toBe('#d42675');
    expect(normalizeHex(' #d2f ')).toBe('#dd22ff');
  });

  it('rejects anything else', () => {
    for (const bad of ['', 'magenta', '#12345', '#gg0000', '#d4267580']) {
      expect(normalizeHex(bad)).toBeNull();
    }
  });
});

describe('rgb conversion', () => {
  it('round trips', () => {
    expect(hexToRgb('#d42675')).toEqual({ r: 212, g: 38, b: 117 });
    expect(rgbToHex({ r: 212, g: 38, b: 117 })).toBe('#d42675');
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
    expect(contrast('#d42675', '#d42675')).toBeCloseTo(1, 10);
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
    expect(withAlpha('#d42675', 1)).toBe('#d42675ff');
    expect(withAlpha('#d42675', 0)).toBe('#d4267500');
    expect(withAlpha('#d42675', 0.22)).toBe('#d4267538');
  });
});

describe('readableInk', () => {
  it('picks white on dark accents and near-black on light ones', () => {
    expect(readableInk('#123c48')).toBe('#ffffff');
    expect(readableInk('#8fcf3f')).toBe('#0b0b0e');
    expect(readableInk('#e0952c')).toBe('#0b0b0e');
  });

  it('clears 4.5:1 on every preset accent', () => {
    for (const { hex } of ACCENT_PRESETS) {
      expect(contrast(hex, readableInk(hex)), hex).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('keeps white on the default magenta and plum presets', () => {
    expect(readableInk('#d42675')).toBe('#ffffff');
    expect(readableInk('#8c3b7a')).toBe('#ffffff');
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
    expect(accentTokens('not a colour').accent).toBe('#d42675');
    expect(accentTokens('', '#1c9c9c').accent).toBe('#1c9c9c');
  });

  it('returns a translucent wash and a legible ink', () => {
    const tokens = accentTokens('#d42675');
    expect(tokens.accentSoft).toMatch(/^#d42675[0-9a-f]{2}$/);
    expect(tokens.accentInk).toBe('#ffffff');
  });
});

describe('themePalette', () => {
  it('keeps strong foreground, subtle, and header contrast across every preset and extreme accent in dark and light mode', () => {
    const colors = [...ACCENT_PRESETS.map((p) => p.hex), '#000000', '#ffffff', '#ffff00'];
    for (const hex of colors) {
      for (const mode of ['dark', 'light'] as const) {
        const p = themePalette(hex, mode);
        expect(contrast(p.foreground, p.surface), `${hex}/${mode} fg-surface`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(p.foreground, p.elevated), `${hex}/${mode} fg-elevated`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(p.muted, p.surface), `${hex}/${mode} muted-surface`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(p.subtle, p.canvas), `${hex}/${mode} subtle-canvas`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(p.headerInk, p.header), `${hex}/${mode} header`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(p.headerMuted, p.header), `${hex}/${mode} header-muted`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('makes light surfaces strictly brighter than dark surfaces', () => {
    const dark = themePalette(DEFAULT_ACCENT, 'dark');
    const light = themePalette(DEFAULT_ACCENT, 'light');
    expect(luminance(light.surface)).toBeGreaterThan(luminance(dark.surface));
    expect(luminance(light.canvas)).toBeGreaterThan(luminance(dark.canvas));
  });

  it('keeps surfaces, borders, and window chrome neutral across different accents', () => {
    const magentaDark = themePalette('#d42675', 'dark');
    const skyDark = themePalette('#38a8ef', 'dark');
    expect(magentaDark.canvas).toBe(skyDark.canvas);
    expect(magentaDark.surface).toBe(skyDark.surface);
    expect(magentaDark.elevated).toBe(skyDark.elevated);
    expect(magentaDark.border).toBe(skyDark.border);
    expect(magentaDark.windowBorder).toBe(skyDark.windowBorder);
    expect(magentaDark.windowShadow).toBe(skyDark.windowShadow);
    expect(magentaDark.accent).not.toBe(skyDark.accent);

    const magentaLight = themePalette('#d42675', 'light');
    const skyLight = themePalette('#38a8ef', 'light');
    expect(magentaLight.canvas).toBe(skyLight.canvas);
    expect(magentaLight.surface).toBe(skyLight.surface);
    expect(magentaLight.elevated).toBe(skyLight.elevated);
    expect(magentaLight.border).toBe(skyLight.border);
    expect(magentaLight.windowBorder).toBe(skyLight.windowBorder);
    expect(magentaLight.windowShadow).toBe(skyLight.windowShadow);
    expect(magentaLight.accent).not.toBe(skyLight.accent);
  });

  it('keeps HLJS syntax and desaturated status tokens above 4.5:1 on code and UI surfaces', () => {
    for (const mode of ['dark', 'light'] as const) {
      const palette = themePalette(DEFAULT_ACCENT, mode);
      expect(contrast(palette.foreground, palette.elevated), `${mode} hljs fg elevated`).toBeGreaterThanOrEqual(4.5);
      for (const [token, hex] of Object.entries(HLJS_TOKENS[mode])) {
        expect(contrast(hex, palette.canvas), `${mode} hljs-${token} canvas`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(hex, palette.elevated), `${mode} hljs-${token} elevated`).toBeGreaterThanOrEqual(4.5);
      }

      const status = STATUS_TOKENS[mode];
      for (const kind of ['infoInk', 'warningInk', 'destructiveInk', 'successInk'] as const) {
        expect(contrast(status[kind], palette.surface), `${mode} ${kind} surface`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(status[kind], palette.elevated), `${mode} ${kind} elevated`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe('windowPalette', () => {
  it('matches the exact teal and white paper reference tokens for default magenta', () => {
    const dark = windowPalette(DEFAULT_ACCENT, 'dark');
    expect(dark.bg).toBe('#024552');
    expect(dark.well).toBe('#01363f');
    expect(dark.raise).toBe('#0a5563');
    expect(dark.ink).toBe('#ffffff');
    expect(dark.ink2).toBe('#b9d3d7');
    expect(dark.accent).toBe('#d42675');
    expect(dark.accentUnder).toBe('#8f1149');
    expect(dark.onAccent).toBe('#ffffff');
    expect(dark.ok).toBe('#8fe0b4');
    expect(dark.bad).toBe('#ffb4ab');

    const light = windowPalette(DEFAULT_ACCENT, 'light');
    expect(light.bg).toBe('#ffffff');
    expect(light.well).toBe('#f1f5f5');
    expect(light.raise).toBe('#ffffff');
    expect(light.ink).toBe('#0f2a30');
    expect(light.ink2).toBe('#51666b');
    expect(light.line).toBe('#dbe4e5');
    expect(light.edge).toBe('#c3cfd1');
    expect(light.under).toBe('#c3cfd1');
    expect(light.ok).toBe('#17694a');
    expect(light.bad).toBe('#a8322a');
  });

  it('clears 4.5:1 contrast across both themes and every preset accent', () => {
    for (const preset of ACCENT_PRESETS) {
      for (const mode of ['dark', 'light'] as const) {
        const p = windowPalette(preset.hex, mode);
        expect(contrast(p.ink, p.bg), `${preset.name}/${mode} ink-bg`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(p.ink2, p.bg), `${preset.name}/${mode} ink2-bg`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(p.ink2, p.well), `${preset.name}/${mode} ink2-well`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(p.ink2, p.raise), `${preset.name}/${mode} ink2-raise`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(p.ok, p.bg), `${preset.name}/${mode} ok-bg`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(p.bad, p.bg), `${preset.name}/${mode} bad-bg`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(p.onAccent, p.accent), `${preset.name}/${mode} onAccent-accent`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
