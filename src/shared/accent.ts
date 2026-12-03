// colour maths for the accent setting. pure, so it can be tested and so the
// settings tab can preview a colour before it is saved.

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface AccentTokens {
  /** the colour itself. */
  accent: string;
  /** a slightly lifted version, for hover. */
  accentHover: string;
  /** a translucent wash, for selected rows and focus rings. */
  accentSoft: string;
  /** black or white, whichever is legible on top of the accent. */
  accentInk: string;
}

const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** accepts `#dd2f7f`, `dd2f7f`, `#d2f`; returns a canonical `#rrggbb`. */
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

/**
 * how much we favour light ink when the two options are close. saturated
 * mid-tones like the default magenta score within a hair of each other, and
 * white on magenta is both the convention and the better-looking half of that
 * tie; only a genuinely light accent (amber, lime) should flip to dark ink.
 */
export const LIGHT_INK_BIAS = 1.25;

/** picks the text colour that reads best on a filled accent button. */
export function readableInk(hex: string, light = '#ffffff', dark = '#0b0b0e'): string {
  return contrast(hex, light) * LIGHT_INK_BIAS >= contrast(hex, dark) ? light : dark;
}

/** the full set of css custom properties the ui paints itself with. */
export function accentTokens(hex: string, fallback = '#dd2f7f'): AccentTokens {
  const accent = normalizeHex(hex) ?? normalizeHex(fallback) ?? '#dd2f7f';
  // dark accents lift towards white on hover, light ones deepen, so hover is
  // always visible whatever the user picked.
  const lift = luminance(accent) > 0.45 ? mix(accent, '#000000', 0.16) : mix(accent, '#ffffff', 0.16);
  return {
    accent,
    accentHover: lift,
    accentSoft: withAlpha(accent, 0.22),
    accentInk: readableInk(accent),
  };
}

export const ACCENT_PRESETS = [
  { name: 'magenta', hex: '#dd2f7f' },
  { name: 'teal', hex: '#1c9c9c' },
  { name: 'amber', hex: '#e0952c' },
  { name: 'violet', hex: '#8b5cf6' },
  { name: 'lime', hex: '#8fcf3f' },
  { name: 'sky', hex: '#38a8ef' },
] as const;
