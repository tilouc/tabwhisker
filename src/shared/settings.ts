// user settings and where they live.
//
// everything sits in chrome.storage.local, never sync: an api key has no
// business being replicated through a google account. the keys are held per
// provider so switching provider does not throw the other two away.

import { DEFAULT_CUSTOM_BASE_URL, DEFAULT_MODELS, normalizeBaseUrl } from '~/llm/models';
import { DEFAULT_ACCENT, normalizeHex } from './accent';
import { isAutofillMode, type AutofillMode } from './autofill';
import { isUiLanguage, type UiLanguage } from './i18n';
import { coerceShortcuts, DEFAULT_SHORTCUTS, type ShortcutMap } from './shortcuts';
import { sanitizeBlockedDomains } from './site-guard';
import { isEffort, isProviderId, PROVIDERS, type Effort, type ProviderId } from './types';

export type ThemeMode = 'dark' | 'light';

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'dark' || value === 'light';
}

export const DEFAULT_OVERLAY_OPACITY = 0.85;
export const MAX_PROFILE_CHARS = 8000;

export interface Settings {
  provider: ProviderId;
  /** free text per provider, so any id the key can reach works. */
  models: Record<ProviderId, string>;
  /** optional fast/low-latency model per provider used for autofill & in-place refine. */
  fastModels: Partial<Record<ProviderId, string>>;
  /** base URL for OpenAI-compatible `custom` provider (Ollama, LM Studio, OpenRouter, Groq…). */
  customBaseUrl: string;
  effort: Effort;
  /** `auto` matches the language of the page or question. */
  replyLanguage: string;
  /** localized interface chrome language across 9 built-in locales. */
  uiLanguage: UiLanguage;
  /** interface color theme: `dark` or `light`. */
  theme: ThemeMode;
  accent: string;
  /** `suggest` shows borders + Tab/button accept; `auto` fills immediately; `off` disables DOM snapshots. */
  autofillMode: AutofillMode;
  /** when true, tabwhisker looks for cookie banners and 3+ known form fields on its own. */
  catProactive: boolean;
  /** separate free-text notes sent ONLY when the user calls the AI; never populates memory rows automatically. */
  aiNotes: string;
  /** user-editable keyboard shortcuts for direct page actions and overlay controls. */
  shortcuts: ShortcutMap;
  /** extra user-blocked domains where tabwhisker never reads, captures, or autofills. */
  blockedDomains: string[];
}

export interface Keys {
  anthropic: string;
  openai: string;
  google: string;
  custom: string;
  'chrome-ai': string;
}

/** anchored window geometry, remembered by the two nearest edges rather than raw x/y. */
export interface AnchoredGeometry {
  side: 'left' | 'right';
  dx: number;
  edge: 'top' | 'bottom';
  dy: number;
  w: number;
  h: number;
}

/** resolved window geometry in viewport CSS pixels. */
export interface Geometry {
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
}

export const SETTINGS_KEY = 'settings';
export const KEYS_KEY = 'keys';
export const GEOMETRY_KEY = 'geometry';

export const DEFAULT_SETTINGS: Settings = {
  provider: 'chrome-ai',
  models: { ...DEFAULT_MODELS },
  fastModels: {},
  customBaseUrl: DEFAULT_CUSTOM_BASE_URL,
  effort: 'high',
  replyLanguage: 'auto',
  uiLanguage: 'en',
  theme: 'dark',
  accent: DEFAULT_ACCENT,
  autofillMode: 'suggest',
  catProactive: true,
  aiNotes: '',
  shortcuts: { ...DEFAULT_SHORTCUTS },
  blockedDomains: [],
};

export const DEFAULT_KEYS: Keys = {
  anthropic: '',
  openai: '',
  google: '',
  custom: '',
  'chrome-ai': '',
};

/** returns the separate notes sent only when the user calls the AI (never memory rows). */
export function aiNotesText(settings: Pick<Settings, 'aiNotes'>): string {
  return settings.aiNotes ?? '';
}

export const GAP = 8;
export const MIN_SIZE = { width: 320, height: 360 };

export const DEFAULT_GEOMETRY: Geometry = {
  x: 16,
  y: 16,
  width: 400,
  height: 520,
  opacity: 1,
};

export type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));
const cl = (value: number, low: number, high: number) =>
  Math.min(Math.max(value, low), Math.max(low, high));

/** converts a screen-pixel pointer delta into CSS pixels for the current tab zoom. */
export function scaleByZoom(delta: number, zoom: number): number {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  return delta / safeZoom;
}

/** stored json is user-editable and may predate a release, so nothing is trusted. */
export function coerceSettings(raw: unknown): Settings {
  const rawInput = (raw ?? {}) as Record<string, unknown>;
  const input = (raw ?? {}) as Partial<Settings>;
  const models = (input.models ?? {}) as Partial<Record<ProviderId, string>>;
  const rawFastModels = (input.fastModels ?? {}) as Partial<Record<ProviderId, string>>;
  const text = (value: unknown, fallback: string) =>
    typeof value === 'string' && value.trim() ? value.trim() : fallback;

  const fastModels: Partial<Record<ProviderId, string>> = {};
  for (const id of PROVIDERS) {
    const val = rawFastModels[id];
    if (typeof val === 'string' && val.trim()) fastModels[id] = val.trim();
  }

  const normalizedBaseUrl = normalizeBaseUrl(
    typeof input.customBaseUrl === 'string' ? input.customBaseUrl : undefined,
  );

  const aiNotes =
    typeof rawInput.aiNotes === 'string'
      ? rawInput.aiNotes.slice(0, MAX_PROFILE_CHARS)
      : DEFAULT_SETTINGS.aiNotes;

  return {
    provider: isProviderId(input.provider) ? input.provider : DEFAULT_SETTINGS.provider,
    models: {
      anthropic: text(models.anthropic, DEFAULT_MODELS.anthropic),
      openai: text(models.openai, DEFAULT_MODELS.openai),
      google: text(models.google, DEFAULT_MODELS.google),
      custom: text(models.custom, DEFAULT_MODELS.custom),
      'chrome-ai': text(models['chrome-ai'], DEFAULT_MODELS['chrome-ai']),
    },
    fastModels,
    customBaseUrl: normalizedBaseUrl || DEFAULT_CUSTOM_BASE_URL,
    effort: isEffort(input.effort) ? input.effort : DEFAULT_SETTINGS.effort,
    replyLanguage: text(input.replyLanguage, DEFAULT_SETTINGS.replyLanguage),
    uiLanguage: isUiLanguage(input.uiLanguage) ? input.uiLanguage : DEFAULT_SETTINGS.uiLanguage,
    theme: isThemeMode(input.theme) ? input.theme : DEFAULT_SETTINGS.theme,
    accent:
      normalizeHex(typeof input.accent === 'string' ? input.accent : '') ?? DEFAULT_SETTINGS.accent,
    autofillMode: isAutofillMode(input.autofillMode)
      ? input.autofillMode
      : DEFAULT_SETTINGS.autofillMode,
    catProactive:
      typeof rawInput.catProactive === 'boolean'
        ? rawInput.catProactive
        : DEFAULT_SETTINGS.catProactive,
    aiNotes,
    shortcuts: coerceShortcuts(input.shortcuts),
    blockedDomains: sanitizeBlockedDomains(input.blockedDomains),
  };
}

export function coerceKeys(raw: unknown): Keys {
  const input = (raw ?? {}) as Partial<Keys>;
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  return {
    anthropic: text(input.anthropic),
    openai: text(input.openai),
    google: text(input.google),
    custom: text(input.custom),
    'chrome-ai': text(input['chrome-ai']),
  };
}

export function coerceGeometry(raw: unknown): Geometry {
  const input = (raw ?? {}) as Partial<Geometry>;
  const num = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return {
    x: num(input.x, DEFAULT_GEOMETRY.x),
    y: num(input.y, DEFAULT_GEOMETRY.y),
    width: Math.max(MIN_SIZE.width, num(input.width, DEFAULT_GEOMETRY.width)),
    height: Math.max(MIN_SIZE.height, num(input.height, DEFAULT_GEOMETRY.height)),
    opacity: 1,
  };
}

export interface Viewport {
  width: number;
  height: number;
}

/**
 * default placement and size when the user has never dragged the window:
 * 27% of page width clamped to [400, 460], 74% of page height clamped to
 * [520, 760], anchored top-right 16px from the edges.
 */
export function normal(viewport: Viewport): AnchoredGeometry {
  return {
    side: 'right',
    dx: 16,
    edge: 'top',
    dy: 16,
    w: Math.round(clamp(viewport.width * 0.27, 400, 460)),
    h: Math.round(clamp(viewport.height * 0.74, 520, 760)),
  };
}

/**
 * resolves an anchored window geometry into a box guaranteed to sit strictly
 * inside the viewport with GAP (8px) on every edge. has no maximum except the
 * page itself; on pages smaller than MIN_SIZE it takes viewport minus 16px.
 */
export function fit(anchor: AnchoredGeometry, viewport: Viewport): Geometry {
  const maxW = Math.max(0, viewport.width - 2 * GAP);
  const maxH = Math.max(0, viewport.height - 2 * GAP);
  const width = cl(anchor.w, Math.min(MIN_SIZE.width, maxW), maxW);
  const height = cl(anchor.h, Math.min(MIN_SIZE.height, maxH), maxH);
  const rawX = anchor.side === 'left' ? anchor.dx : viewport.width - anchor.dx - width;
  const rawY = anchor.edge === 'top' ? anchor.dy : viewport.height - anchor.dy - height;
  return {
    x: cl(rawX, GAP, viewport.width - GAP - width),
    y: cl(rawY, GAP, viewport.height - GAP - height),
    width,
    height,
    opacity: 1,
  };
}

/** remembers the two nearest edges instead of raw x and y coordinates. */
export function keep(
  box: Pick<Geometry, 'x' | 'y' | 'width' | 'height'>,
  viewport: Viewport,
): AnchoredGeometry {
  const r = viewport.width - box.x - box.width;
  const d = viewport.height - box.y - box.height;
  return {
    w: box.width,
    h: box.height,
    side: box.x <= r ? 'left' : 'right',
    dx: Math.min(box.x, r),
    edge: box.y <= d ? 'top' : 'bottom',
    dy: Math.min(box.y, d),
  };
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * parses a stored geometry record. valid anchored records are kept as-is;
 * legacy `{ x, y, width, height }` records are converted once to the nearest
 * edges against `viewport` while preserving their chosen width/height (floored
 * at MIN_SIZE).
 */
export function coerceAnchoredGeometry(
  raw: unknown,
  viewport: Viewport,
): { anchored: AnchoredGeometry | null; migrated: boolean } {
  if (!raw || typeof raw !== 'object') {
    return { anchored: null, migrated: false };
  }
  const input = raw as Record<string, unknown>;
  if (
    (input.side === 'left' || input.side === 'right') &&
    (input.edge === 'top' || input.edge === 'bottom') &&
    isFiniteNumber(input.dx) &&
    isFiniteNumber(input.dy) &&
    isFiniteNumber(input.w) &&
    isFiniteNumber(input.h) &&
    input.w > 0 &&
    input.h > 0
  ) {
    return {
      anchored: {
        side: input.side,
        dx: input.dx,
        edge: input.edge,
        dy: input.dy,
        w: input.w,
        h: input.h,
      },
      migrated: false,
    };
  }
  if (
    isFiniteNumber(input.x) &&
    isFiniteNumber(input.y) &&
    isFiniteNumber(input.width) &&
    isFiniteNumber(input.height) &&
    input.width > 0 &&
    input.height > 0
  ) {
    const maxW = Math.max(0, viewport.width - 2 * GAP);
    const maxH = Math.max(0, viewport.height - 2 * GAP);
    const dispW = cl(input.width, Math.min(MIN_SIZE.width, maxW), maxW);
    const dispH = cl(input.height, Math.min(MIN_SIZE.height, maxH), maxH);
    const dispX = cl(input.x, GAP, viewport.width - GAP - dispW);
    const dispY = cl(input.y, GAP, viewport.height - GAP - dispH);
    const converted = keep({ x: dispX, y: dispY, width: dispW, height: dispH }, viewport);
    return {
      anchored: {
        ...converted,
        w: Math.max(MIN_SIZE.width, input.width),
        h: Math.max(MIN_SIZE.height, input.height),
      },
      migrated: true,
    };
  }
  return { anchored: null, migrated: false };
}

/**
 * keeps a geometry box strictly inside the viewport with GAP (8px) on every
 * edge. shrinks to viewport minus 16px when the page is smaller than MIN_SIZE
 * and imposes no maximum beyond the page itself.
 */
export function clampToViewport(value: Geometry, viewport: Viewport): Geometry {
  const maxW = Math.max(0, viewport.width - 2 * GAP);
  const maxH = Math.max(0, viewport.height - 2 * GAP);
  const width = cl(value.width, Math.min(MIN_SIZE.width, maxW), maxW);
  const height = cl(value.height, Math.min(MIN_SIZE.height, maxH), maxH);
  return {
    ...value,
    width,
    height,
    x: cl(value.x, GAP, viewport.width - GAP - width),
    y: cl(value.y, GAP, viewport.height - GAP - height),
  };
}

/**
 * computes a new window geometry while dragging any of the 8 resize edges or
 * corners, anchoring the opposite edge and stopping at GAP (8px) from each
 * viewport border. no maximum size beyond the page.
 */
export function resizeGeometry(
  base: Geometry,
  edge: ResizeEdge,
  dx: number,
  dy: number,
  viewport: Viewport,
): Geometry {
  const mw = Math.min(MIN_SIZE.width, base.width);
  const mh = Math.min(MIN_SIZE.height, base.height);

  let x = base.x;
  let y = base.y;
  let width = base.width;
  let height = base.height;

  if (edge.includes('e')) {
    width = cl(base.width + dx, mw, viewport.width - GAP - base.x);
  } else if (edge.includes('w')) {
    width = cl(base.width - dx, mw, base.x + base.width - GAP);
    x = base.x + base.width - width;
  }

  if (edge.includes('s')) {
    height = cl(base.height + dy, mh, viewport.height - GAP - base.y);
  } else if (edge.includes('n')) {
    height = cl(base.height - dy, mh, base.y + base.height - GAP);
    y = base.y + base.height - height;
  }

  return { ...base, x, y, width, height };
}

export interface WindowGeometryController {
  readonly preferred: AnchoredGeometry | null;
  readonly displayed: Geometry;
  hydrate(raw: unknown, viewport: Viewport): boolean;
  fit(viewport: Viewport): Geometry;
  moveTo(x: number, y: number, viewport: Viewport): Geometry;
  resizeTo(next: Geometry, viewport: Viewport): Geometry;
  toggleFullHeight(viewport: Viewport): Geometry;
  commit(): void;
}

/**
 * keeps the user's anchored choice separate from the viewport-clamped
 * displayed box. when `preferred` is null, `normal(viewport)` is recomputed
 * on every resize. only a drag updates the saved anchor and size.
 */
export function createWindowGeometry(
  initial?: AnchoredGeometry | null,
  onSave?: (preferred: AnchoredGeometry) => void,
): WindowGeometryController {
  let preferred: AnchoredGeometry | null = initial ? { ...initial } : null;
  let beforeFullHeight: AnchoredGeometry | null | undefined;
  let displayed: Geometry = preferred ? fit(preferred, { width: 1440, height: 900 }) : { ...DEFAULT_GEOMETRY };

  return {
    get preferred(): AnchoredGeometry | null {
      return preferred ? { ...preferred } : null;
    },
    get displayed(): Geometry {
      return { ...displayed };
    },
    hydrate(raw: unknown, viewport: Viewport): boolean {
      const parsed = coerceAnchoredGeometry(raw, viewport);
      preferred = parsed.anchored;
      beforeFullHeight = undefined;
      displayed = fit(preferred ?? normal(viewport), viewport);
      return parsed.migrated;
    },
    fit(viewport: Viewport): Geometry {
      displayed = fit(preferred ?? normal(viewport), viewport);
      return { ...displayed };
    },
    moveTo(x: number, y: number, viewport: Viewport): Geometry {
      const base = preferred ?? normal(viewport);
      const current = fit(base, viewport);
      const nextBox: Geometry = {
        ...current,
        x: cl(x, GAP, viewport.width - GAP - current.width),
        y: cl(y, GAP, viewport.height - GAP - current.height),
      };
      const anchored = keep(nextBox, viewport);
      displayed = nextBox;
      preferred = {
        ...anchored,
        w: base.w,
        h: base.h,
      };
      return { ...displayed };
    },
    resizeTo(next: Geometry, viewport: Viewport): Geometry {
      beforeFullHeight = undefined;
      const clamped = clampToViewport(next, viewport);
      preferred = keep(clamped, viewport);
      displayed = clamped;
      return { ...displayed };
    },
    toggleFullHeight(viewport: Viewport): Geometry {
      if (beforeFullHeight !== undefined) {
        preferred = beforeFullHeight ? { ...beforeFullHeight } : null;
        beforeFullHeight = undefined;
      } else {
        beforeFullHeight = preferred ? { ...preferred } : null;
        const base = preferred ?? normal(viewport);
        preferred = { ...base, edge: 'top', dy: GAP, h: 1e5 };
      }
      displayed = fit(preferred ?? normal(viewport), viewport);
      return { ...displayed };
    },
    commit(): void {
      if (!preferred) return;
      const toSave =
        beforeFullHeight !== undefined
          ? { ...preferred, h: displayed.height }
          : { ...preferred };
      onSave?.(toSave);
    },
  };
}

let cachedSettings: Settings | null = null;
let cachedKeys: Keys | null = null;
let cachedGeometry: Geometry | null = null;
let settingsInFlight: Promise<Settings> | null = null;
let keysInFlight: Promise<Keys> | null = null;
let boundStorageOnChanged: unknown = null;

function cloneSettings(s: Settings): Settings {
  return {
    ...s,
    models: { ...s.models },
    fastModels: { ...s.fastModels },
    shortcuts: { ...s.shortcuts },
    blockedDomains: [...s.blockedDomains],
  };
}

function ensureStorageL1Cache(): boolean {
  if (typeof chrome === 'undefined' || typeof chrome.storage?.onChanged?.addListener !== 'function') {
    cachedSettings = null;
    cachedKeys = null;
    cachedGeometry = null;
    settingsInFlight = null;
    keysInFlight = null;
    boundStorageOnChanged = null;
    return false;
  }
  if (boundStorageOnChanged !== chrome.storage.onChanged) {
    boundStorageOnChanged = chrome.storage.onChanged;
    cachedSettings = null;
    cachedKeys = null;
    cachedGeometry = null;
    settingsInFlight = null;
    keysInFlight = null;
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      if (SETTINGS_KEY in changes) {
        cachedSettings = null;
        settingsInFlight = null;
      }
      if (KEYS_KEY in changes) {
        cachedKeys = null;
        keysInFlight = null;
      }
      if (GEOMETRY_KEY in changes) {
        cachedGeometry = null;
      }
    });
  }
  return true;
}

export function peekCachedSettings(): Settings | null {
  return cachedSettings ? cloneSettings(cachedSettings) : null;
}

export function peekCachedKeys(): Keys | null {
  return cachedKeys ? { ...cachedKeys } : null;
}

export async function loadSettings(): Promise<Settings> {
  const useCache = ensureStorageL1Cache();
  if (useCache && cachedSettings) return cloneSettings(cachedSettings);
  if (useCache && settingsInFlight) return cloneSettings(await settingsInFlight);
  const run = (async () => {
    const stored = await chrome.storage.local.get(SETTINGS_KEY);
    const coerced = coerceSettings(stored[SETTINGS_KEY]);
    if (useCache) cachedSettings = coerced;
    return coerced;
  })();
  if (useCache) {
    settingsInFlight = run;
    try {
      return cloneSettings(await run);
    } finally {
      if (settingsInFlight === run) settingsInFlight = null;
    }
  }
  return run;
}

export async function saveSettings(settings: Settings): Promise<void> {
  const coerced = coerceSettings(settings);
  await chrome.storage.local.set({ [SETTINGS_KEY]: coerced });
  if (ensureStorageL1Cache()) {
    cachedSettings = coerced;
    settingsInFlight = null;
  }
}

export async function loadKeys(): Promise<Keys> {
  const useCache = ensureStorageL1Cache();
  if (useCache && cachedKeys) return { ...cachedKeys };
  if (useCache && keysInFlight) return { ...(await keysInFlight) };
  const run = (async () => {
    const stored = await chrome.storage.local.get(KEYS_KEY);
    const coerced = coerceKeys(stored[KEYS_KEY]);
    if (useCache) cachedKeys = coerced;
    return coerced;
  })();
  if (useCache) {
    keysInFlight = run;
    try {
      return { ...(await run) };
    } finally {
      if (keysInFlight === run) keysInFlight = null;
    }
  }
  return run;
}

export async function saveKeys(keys: Keys): Promise<void> {
  const coerced = coerceKeys(keys);
  await chrome.storage.local.set({ [KEYS_KEY]: coerced });
  if (ensureStorageL1Cache()) {
    cachedKeys = coerced;
    keysInFlight = null;
  }
}

export async function loadGeometry(): Promise<Geometry> {
  const useCache = ensureStorageL1Cache();
  if (useCache && cachedGeometry) return { ...cachedGeometry };
  const stored = await chrome.storage.local.get(GEOMETRY_KEY);
  const coerced = coerceGeometry(stored[GEOMETRY_KEY]);
  if (useCache) cachedGeometry = coerced;
  return { ...coerced };
}

export async function saveGeometry(geometry: Geometry): Promise<void> {
  const coerced = coerceGeometry(geometry);
  await chrome.storage.local.set({ [GEOMETRY_KEY]: coerced });
  if (ensureStorageL1Cache()) {
    cachedGeometry = coerced;
  }
}
