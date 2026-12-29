// colour maths for the accent setting and neutral dark/light palettes.

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface AccentTokens {
  accent: string;
  accentHover: string;
  accentSoft: string;
  accentInk: string;
}

const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** accepts `#d42675`, `d42675`, `#d2f`; returns a canonical `#rrggbb`. */
export function normalizeHex(input: string): string | null {
  const match = HEX.exec(input.trim());
  if (!match) return null;
  const body = match[1]!.toLowerCase();
  const full =
    body.length === 3
      ? body
          .split('')
          .map((c) => c + c)
          .join('')
      : body;
  return `#${full}`;
}

export function hexToRgb(hex: string): Rgb | null {
  const normal = normalizeHex(hex);
  if (!normal) return null;
  return {
    r: parseInt(normal.slice(1, 3), 16),
    g: parseInt(normal.slice(3, 5), 16),
    b: parseInt(normal.slice(5, 7), 16),
  };
}

export function rgbToHex({ r, g, b }: Rgb): string {
  const byte = (n: number) =>
    Math.round(Math.min(255, Math.max(0, n)))
      .toString(16)
      .padStart(2, '0');
  return `#${byte(r)}${byte(g)}${byte(b)}`;
}

/** srgb relative luminance, per wcag 2. */
export function luminance(hex: string): number {
  const rgb = hexToRgb(hex);
  if (!rgb) return 0;
  const channel = (value: number) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

/** wcag contrast ratio, 1 (identical) to 21 (black on white). */
export function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** blends two colours; `amount` 0 keeps `from`, 1 lands on `to`. */
export function mix(from: string, to: string, amount: number): string {
  const a = hexToRgb(from);
  const b = hexToRgb(to);
  if (!a || !b) return normalizeHex(from) ?? '#000000';
  const t = Math.min(1, Math.max(0, amount));
  return rgbToHex({
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  });
}

/** appends an alpha byte, giving the `#rrggbbaa` form css understands. */
export function withAlpha(hex: string, alpha: number): string {
  const normal = normalizeHex(hex) ?? '#000000';
  const byte = Math.round(Math.min(1, Math.max(0, alpha)) * 255)
    .toString(16)
    .padStart(2, '0');
  return `${normal}${byte}`;
}

/** favour light ink on saturated mid-tones when contrast against dark ink is similar. */
export const LIGHT_INK_BIAS = 1.25;

/** picks the text colour that reads best on a filled accent button. */
export function readableInk(hex: string, light = '#ffffff', dark = '#0b0b0e'): string {
  return contrast(hex, light) * LIGHT_INK_BIAS >= contrast(hex, dark) ? light : dark;
}

export const DEFAULT_ACCENT = '#d42675';

/** computes accent tokens for interactive controls and active highlights. */
export function accentTokens(hex: string, fallback = DEFAULT_ACCENT): AccentTokens {
  const accent = normalizeHex(hex) ?? normalizeHex(fallback) ?? DEFAULT_ACCENT;
  const lift = luminance(accent) > 0.45 ? mix(accent, '#000000', 0.16) : mix(accent, '#ffffff', 0.16);
  return {
    accent,
    accentHover: lift,
    accentSoft: withAlpha(accent, 0.22),
    accentInk: readableInk(accent),
  };
}

export const ACCENT_PRESETS = [
  { name: 'magenta', hex: '#d42675' },
  { name: 'teal', hex: '#1c9c9c' },
  { name: 'amber', hex: '#e0952c' },
  { name: 'plum', hex: '#8c3b7a' },
  { name: 'lime', hex: '#8fcf3f' },
  { name: 'sky', hex: '#38a8ef' },
] as const;

export interface WindowPalette {
  bg: string;
  well: string;
  raise: string;
  ink: string;
  ink2: string;
  line: string;
  edge: string;
  under: string;
  accent: string;
  accentUnder: string;
  onAccent: string;
  ok: string;
  bad: string;
  windowShadow: string;
}

/** exact floating-window palette from `.scratch/ui/fenetre.html` (teal dark, paper light). */
export function windowPalette(
  hex: string,
  theme: 'dark' | 'light',
  fallback = DEFAULT_ACCENT,
): WindowPalette {
  const accent = normalizeHex(hex) ?? normalizeHex(fallback) ?? DEFAULT_ACCENT;
  const accentUnder = accent === DEFAULT_ACCENT ? '#8f1149' : mix(accent, '#000000', 0.34);
  const onAccent = accent === DEFAULT_ACCENT ? '#ffffff' : readableInk(accent);

  if (theme === 'dark') {
    return {
      bg: '#024552',
      well: '#01363f',
      raise: '#0a5563',
      ink: '#ffffff',
      ink2: '#b9d3d7',
      line: '#ffffff26',
      edge: '#ffffff33',
      under: '#012a32',
      accent,
      accentUnder,
      onAccent,
      ok: '#8fe0b4',
      bad: '#ffb4ab',
      windowShadow: '0 0 0 1px #00141a40, 0 22px 50px -12px #00141a80, 0 4px 12px #00141a2e',
    };
  }

  return {
    bg: '#ffffff',
    well: '#f1f5f5',
    raise: '#ffffff',
    ink: '#0f2a30',
    ink2: '#51666b',
    line: '#dbe4e5',
    edge: '#c3cfd1',
    under: '#c3cfd1',
    accent,
    accentUnder,
    onAccent,
    ok: '#17694a',
    bad: '#a8322a',
    windowShadow: '0 0 0 1px #00141a1f, 0 22px 50px -14px #00141a47, 0 4px 12px #00141a14',
  };
}

export const HLJS_TOKENS = {
  dark: {
    keyword: '#f472b6',
    string: '#6ee7b7',
    number: '#fbbf24',
    comment: '#9ca3af',
    title: '#93c5fd',
    attr: '#c4b5fd',
  },
  light: {
    keyword: '#be185d',
    string: '#046c4e',
    number: '#9a4607',
    comment: '#575763',
    title: '#1d4ed8',
    attr: '#6d28d9',
  },
} as const;

export const STATUS_TOKENS = {
  dark: {
    info: '#6897d4',
    infoInk: '#a8c7ee',
    infoSoft: 'rgba(104, 151, 212, 0.12)',
    warning: '#c99846',
    warningInk: '#e5c589',
    warningSoft: 'rgba(201, 152, 70, 0.12)',
    destructive: '#cf625b',
    destructiveInk: '#efb3ae',
    destructiveSoft: 'rgba(207, 98, 91, 0.12)',
    success: '#55a676',
    successInk: '#a8dab9',
    successSoft: 'rgba(85, 166, 118, 0.12)',
  },
  light: {
    info: '#2d5fa1',
    infoInk: '#234d86',
    infoSoft: 'rgba(45, 95, 161, 0.09)',
    warning: '#9a6919',
    warningInk: '#7c5210',
    warningSoft: 'rgba(154, 105, 25, 0.09)',
    destructive: '#b4433c',
    destructiveInk: '#8f2e28',
    destructiveSoft: 'rgba(180, 67, 60, 0.09)',
    success: '#2c7a4d',
    successInk: '#1f5e39',
    successSoft: 'rgba(44, 122, 77, 0.09)',
  },
} as const;

export interface ThemePalette extends AccentTokens {
  canvas: string;
  surface: string;
  elevated: string;
  elevatedHover: string;
  border: string;
  borderStrong: string;
  header: string;
  headerSubtle: string;
  headerBorder: string;
  headerInk: string;
  headerMuted: string;
  headerHover: string;
  foreground: string;
  muted: string;
  subtle: string;
  windowBorder: string;
  windowShadow: string;
  popoverShadow: string;
}

/** builds a neutral dark or light palette with the accent reserved for interactive focus. */
export function themePalette(
  hex: string,
  theme: 'dark' | 'light',
  fallback = DEFAULT_ACCENT,
): ThemePalette {
  const base = accentTokens(hex, fallback);
  const accentSoft = withAlpha(base.accent, theme === 'light' ? 0.14 : 0.2);

  if (theme === 'dark') {
    return {
      ...base,
      accentSoft,
      canvas: '#0a0a0b',
      surface: '#111113',
      elevated: '#18181b',
      elevatedHover: '#1f1f23',
      border: '#ffffff14',
      borderStrong: '#ffffff24',
      header: '#111113',
      headerSubtle: '#18181b',
      headerBorder: '#ffffff14',
      headerInk: '#ededef',
      headerMuted: '#a1a1aa',
      headerHover: 'rgba(255, 255, 255, 0.06)',
      foreground: '#ededef',
      muted: '#a1a1aa',
      subtle: '#8b8b94',
      windowBorder: '#ffffff14',
      windowShadow: '0 0 0 1px rgba(255, 255, 255, 0.08), 0 12px 32px -8px rgba(0, 0, 0, 0.45), 0 2px 6px rgba(0, 0, 0, 0.2)',
      popoverShadow: '0 8px 24px -6px rgba(0, 0, 0, 0.48), 0 2px 6px rgba(0, 0, 0, 0.24)',
    };
  }

  return {
    ...base,
    accentSoft,
    canvas: '#fafafa',
    surface: '#ffffff',
    elevated: '#f4f4f5',
    elevatedHover: '#ececef',
    border: '#0000000f',
    borderStrong: '#0000001f',
    header: '#ffffff',
    headerSubtle: '#f4f4f5',
    headerBorder: '#0000000f',
    headerInk: '#18181b',
    headerMuted: '#52525b',
    headerHover: 'rgba(0, 0, 0, 0.05)',
    foreground: '#18181b',
    muted: '#52525b',
    subtle: '#6b6b73',
    windowBorder: '#0000000f',
    windowShadow: '0 0 0 1px rgba(0, 0, 0, 0.06), 0 12px 32px -8px rgba(0, 0, 0, 0.12), 0 2px 6px rgba(0, 0, 0, 0.06)',
    popoverShadow: '0 8px 24px -6px rgba(0, 0, 0, 0.14), 0 2px 6px rgba(0, 0, 0, 0.06)',
  };
}
