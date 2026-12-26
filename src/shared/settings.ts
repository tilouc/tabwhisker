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
  /** learn & replay non-sensitive form field mappings locally (0 ms / 0 token) with LLM self-healing. */
  siteCacheEnabled: boolean;
  /** single local user profile/memory used to fill forms. */
  autofillProfile: string;
  /** opt-in chrome.debugger CDP fallback for inputs that reject synthetic DOM events (local CDP build). */
  trustedInputCdp: boolean;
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

/** window geometry, remembered between pages and sessions. */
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
  siteCacheEnabled: true,
  autofillProfile: '',
  trustedInputCdp: false,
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

/** returns the single local user profile text. */
export function activeProfileText(settings: Pick<Settings, 'autofillProfile'>): string {
  return settings.autofillProfile ?? '';
}

export const DEFAULT_GEOMETRY: Geometry = {
  x: 24,
  y: 24,
  width: 460,
  height: 620,
  opacity: 1,
};

export const MIN_SIZE = { width: 280, height: 240 };
export const MAX_SIZE = { width: 520, height: 700 };

export type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** stored json is user-editable and may predate a release, so nothing is trusted. */
export function coerceSettings(raw: unknown): Settings {
  const rawInput = (raw ?? {}) as Record<string, unknown>;
  const input = (raw ?? {}) as Partial<Settings>;
  const models = (input.models ?? {}) as Partial<Record<ProviderId, string>>;
  const rawFastModels = (input.fastModels ?? {}) as Partial<Record<ProviderId, string>>;
  const text = (value: unknown, fallback: string) =>
    typeof value === 'string' && value.trim() ? value.trim() : fallback;
  const bool = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback);

  const fastModels: Partial<Record<ProviderId, string>> = {};
  for (const id of PROVIDERS) {
    const val = rawFastModels[id];
    if (typeof val === 'string' && val.trim()) fastModels[id] = val.trim();
  }

  const normalizedBaseUrl = normalizeBaseUrl(
    typeof input.customBaseUrl === 'string' ? input.customBaseUrl : undefined,
  );

  const legacyProfile =
    typeof input.autofillProfile === 'string'
      ? input.autofillProfile.slice(0, MAX_PROFILE_CHARS)
      : DEFAULT_SETTINGS.autofillProfile;

  let mergedProfile = legacyProfile;
  if (Array.isArray(rawInput.profiles)) {
    const legacyProfiles: { id: string; content: string }[] = [];
    for (const rawProfile of rawInput.profiles.slice(0, 12)) {
      if (!rawProfile || typeof rawProfile !== 'object') continue;
      const p = rawProfile as { id?: unknown; content?: unknown };
      const id = typeof p.id === 'string' ? p.id.trim() : '';
      const content = typeof p.content === 'string' ? p.content.trim() : '';
      legacyProfiles.push({ id, content });
    }
    if (legacyProfiles.length > 0) {
      const activeId =
        typeof rawInput.activeProfileId === 'string' ? rawInput.activeProfileId.trim() : '';
      const activeIdx = legacyProfiles.findIndex((p) => p.id && p.id === activeId);
      const activeEntry = activeIdx >= 0 ? legacyProfiles[activeIdx]! : legacyProfiles[0]!;
      const parts: string[] = [];
      const seen = new Set<string>();
      const pushUnique = (value: string) => {
        const trimmed = value.trim();
        if (!trimmed || seen.has(trimmed)) return;
        seen.add(trimmed);
        parts.push(trimmed);
      };
      pushUnique(activeEntry.content || legacyProfile);
      for (let i = 0; i < legacyProfiles.length; i += 1) {
        if (i === (activeIdx >= 0 ? activeIdx : 0)) continue;
        pushUnique(legacyProfiles[i]!.content);
      }
      mergedProfile = parts.join('\n\n').slice(0, MAX_PROFILE_CHARS);
    }
  }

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
    siteCacheEnabled: bool(input.siteCacheEnabled, DEFAULT_SETTINGS.siteCacheEnabled),
    autofillProfile: mergedProfile,
    trustedInputCdp: bool(input.trustedInputCdp, DEFAULT_SETTINGS.trustedInputCdp),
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
    width: clamp(num(input.width, DEFAULT_GEOMETRY.width), MIN_SIZE.width, MAX_SIZE.width),
    height: clamp(num(input.height, DEFAULT_GEOMETRY.height), MIN_SIZE.height, MAX_SIZE.height),
    opacity: 1,
  };
}

export interface Viewport {
  width: number;
  height: number;
}

/** how much of the title bar must stay on screen to be grabbable again. */
export const KEEP_VISIBLE = 72;

/**
 * keeps the window inside the viewport it is floating over. it may hang off
 * the left or right edge — that is a reasonable place to park it — but never
 * so far that there is nothing left to grab, and never above the top edge,
 * where the title bar would be out of reach entirely.
 */
export function clampToViewport(value: Geometry, viewport: Viewport): Geometry {
  const maxWidth = Math.max(MIN_SIZE.width, Math.min(MAX_SIZE.width, viewport.width));
  const maxHeight = Math.max(MIN_SIZE.height, Math.min(MAX_SIZE.height, viewport.height));
  const width = clamp(value.width, MIN_SIZE.width, maxWidth);
  const height = clamp(value.height, MIN_SIZE.height, maxHeight);
  return {
    ...value,
    width,
    height,
    x: Math.max(KEEP_VISIBLE - width, Math.min(value.x, viewport.width - KEEP_VISIBLE)),
    y: Math.max(0, Math.min(value.y, Math.max(0, viewport.height - 32))),
  };
}

/**
 * computes a new window geometry while dragging any of the 8 resize edges or
 * corners, anchoring the opposite edge when clamping to MIN_SIZE / MAX_SIZE or
 * the viewport ceiling so the window never drifts.
 */
export function resizeGeometry(
  base: Geometry,
  edge: ResizeEdge,
  dx: number,
  dy: number,
  viewport: Viewport,
): Geometry {
  const maxWidth = Math.max(MIN_SIZE.width, Math.min(MAX_SIZE.width, viewport.width));
  const maxHeight = Math.max(MIN_SIZE.height, Math.min(MAX_SIZE.height, viewport.height));

  let x = base.x;
  let y = base.y;
  let width = base.width;
  let height = base.height;

  if (edge.includes('e')) {
    width = clamp(base.width + dx, MIN_SIZE.width, maxWidth);
  } else if (edge.includes('w')) {
    const right = base.x + base.width;
    width = clamp(base.width - dx, MIN_SIZE.width, maxWidth);
    x = right - width;
  }

  if (edge.includes('s')) {
    height = clamp(base.height + dy, MIN_SIZE.height, maxHeight);
  } else if (edge.includes('n')) {
    const bottom = base.y + base.height;
    let nextHeight = clamp(base.height - dy, MIN_SIZE.height, maxHeight);
    let nextY = bottom - nextHeight;
    if (nextY < 0) {
      nextY = 0;
      nextHeight = clamp(bottom, MIN_SIZE.height, maxHeight);
    }
    height = nextHeight;
    y = nextY;
  }

  return clampToViewport({ ...base, x, y, width, height }, viewport);
}

export interface WindowGeometryController {
  readonly preferred: Geometry;
  readonly displayed: Geometry;
  hydrate(raw: unknown, viewport: Viewport): Geometry;
  fit(viewport: Viewport): Geometry;
  moveTo(x: number, y: number, viewport: Viewport): Geometry;
  resizeTo(next: Geometry, viewport: Viewport): Geometry;
  commit(): void;
}

/**
 * Keeps the user's chosen window size/position separate from the viewport-clamped
 * displayed box. Resizing Chrome only calls `fit()`, so the chosen size returns
 * intact once Chrome grows again. Moving while Chrome is small updates only x/y.
 */
export function createWindowGeometry(
  initial?: unknown,
  onSave?: (preferred: Geometry) => void,
): WindowGeometryController {
  let preferred = coerceGeometry(initial);
  let displayed = { ...preferred };

  return {
    get preferred(): Geometry {
      return { ...preferred };
    },
    get displayed(): Geometry {
      return { ...displayed };
    },
    hydrate(raw: unknown, viewport: Viewport): Geometry {
      preferred = coerceGeometry(raw);
      displayed = clampToViewport(preferred, viewport);
      return { ...displayed };
    },
    fit(viewport: Viewport): Geometry {
      displayed = clampToViewport(preferred, viewport);
      return { ...displayed };
    },
    moveTo(x: number, y: number, viewport: Viewport): Geometry {
      displayed = clampToViewport({ ...preferred, x, y }, viewport);
      preferred = { ...preferred, x: displayed.x, y: displayed.y };
      return { ...displayed };
    },
    resizeTo(next: Geometry, viewport: Viewport): Geometry {
      const clamped = clampToViewport(next, viewport);
      preferred = clamped;
      displayed = clamped;
      return { ...displayed };
    },
    commit(): void {
      onSave?.({ ...preferred });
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
