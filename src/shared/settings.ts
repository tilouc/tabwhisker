// user settings and where they live.
//
// everything sits in chrome.storage.local, never sync: an api key has no
// business being replicated through a google account. the keys are held per
// provider so switching provider does not throw the other two away.

import { DEFAULT_MODELS } from '~/llm/models';
import { isAutofillMode, type AutofillMode } from './autofill';
import { coerceShortcuts, DEFAULT_SHORTCUTS, type ShortcutMap } from './shortcuts';
import { isEffort, isProviderId, type Effort, type ProviderId } from './types';

export interface Settings {
  provider: ProviderId;
  /** free text per provider, so any id the key can reach works. */
  models: Record<ProviderId, string>;
  effort: Effort;
  /** preferred language when writing code, e.g. `python`. */
  codeLanguage: string;
  /** `auto` matches the language of the page or question. */
  replyLanguage: string;
  accent: string;
  /** `suggest` shows borders + Tab/button accept; `auto` fills immediately; `off` disables DOM snapshots. */
  autofillMode: AutofillMode;
  /** suggestion border opacity on the page: 0 (fully transparent) to 1. */
  autofillOverlayOpacity: number;
  /** press Tab on the page to accept active autofill suggestions. */
  autofillTabToAccept: boolean;
  /** automatically screenshot the active tab when running solve/autofill with no queued shots. */
  autoCapture: boolean;
  /** fast autofill: DOM+text without heavy screenshot + low reasoning effort when fields are readable. */
  autofillFastMode: boolean;
  /** optional local user profile/memory (name, role, bio, tone) used when drafting/filling forms. */
  autofillProfile: string;
  /** opt-in chrome.debugger CDP fallback for inputs that reject synthetic DOM events (local CDP build). */
  trustedInputCdp: boolean;
  /** user-editable keyboard shortcuts for direct page actions and overlay controls. */
  shortcuts: ShortcutMap;
}

export interface Keys {
  anthropic: string;
  openai: string;
  google: string;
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
  provider: 'anthropic',
  models: { ...DEFAULT_MODELS },
  effort: 'high',
  codeLanguage: 'python',
  replyLanguage: 'auto',
  accent: '#dd2f7f',
  autofillMode: 'suggest',
  autofillOverlayOpacity: 0.85,
  autofillTabToAccept: true,
  autoCapture: true,
  autofillFastMode: true,
  autofillProfile: '',
  trustedInputCdp: false,
  shortcuts: { ...DEFAULT_SHORTCUTS },
};

export const DEFAULT_KEYS: Keys = { anthropic: '', openai: '', google: '' };

export const DEFAULT_GEOMETRY: Geometry = {
  x: 24,
  y: 24,
  width: 420,
  height: 560,
  opacity: 1,
};

export const MIN_SIZE = { width: 320, height: 260 };
/** the window may fade a long way, but never to the point of being unfindable. */
export const MIN_OPACITY = 0.1;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** stored json is user-editable and may predate a release, so nothing is trusted. */
export function coerceSettings(raw: unknown): Settings {
  const input = (raw ?? {}) as Partial<Settings>;
  const models = (input.models ?? {}) as Partial<Record<ProviderId, string>>;
  const text = (value: unknown, fallback: string) =>
    typeof value === 'string' && value.trim() ? value.trim() : fallback;
  const bool = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback);
  const unit = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? clamp(value, 0, 1) : fallback;

  return {
    provider: isProviderId(input.provider) ? input.provider : DEFAULT_SETTINGS.provider,
    models: {
      anthropic: text(models.anthropic, DEFAULT_MODELS.anthropic),
      openai: text(models.openai, DEFAULT_MODELS.openai),
      google: text(models.google, DEFAULT_MODELS.google),
    },
    effort: isEffort(input.effort) ? input.effort : DEFAULT_SETTINGS.effort,
    codeLanguage: text(input.codeLanguage, DEFAULT_SETTINGS.codeLanguage),
    replyLanguage: text(input.replyLanguage, DEFAULT_SETTINGS.replyLanguage),
    accent: text(input.accent, DEFAULT_SETTINGS.accent),
    autofillMode: isAutofillMode(input.autofillMode)
      ? input.autofillMode
      : DEFAULT_SETTINGS.autofillMode,
    autofillOverlayOpacity: unit(
      input.autofillOverlayOpacity,
      DEFAULT_SETTINGS.autofillOverlayOpacity,
    ),
    autofillTabToAccept: bool(input.autofillTabToAccept, DEFAULT_SETTINGS.autofillTabToAccept),
    autoCapture: bool(input.autoCapture, DEFAULT_SETTINGS.autoCapture),
    autofillFastMode: bool(input.autofillFastMode, DEFAULT_SETTINGS.autofillFastMode),
    autofillProfile:
      typeof input.autofillProfile === 'string'
        ? input.autofillProfile.slice(0, 2000)
        : DEFAULT_SETTINGS.autofillProfile,
    trustedInputCdp: bool(input.trustedInputCdp, DEFAULT_SETTINGS.trustedInputCdp),
    shortcuts: coerceShortcuts(input.shortcuts),
  };
}

export function coerceKeys(raw: unknown): Keys {
  const input = (raw ?? {}) as Partial<Keys>;
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  return {
    anthropic: text(input.anthropic),
    openai: text(input.openai),
    google: text(input.google),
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
    opacity: clamp(num(input.opacity, DEFAULT_GEOMETRY.opacity), MIN_OPACITY, 1),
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
  const width = Math.max(MIN_SIZE.width, Math.min(value.width, Math.max(MIN_SIZE.width, viewport.width)));
  const height = Math.max(
    MIN_SIZE.height,
    Math.min(value.height, Math.max(MIN_SIZE.height, viewport.height)),
  );
  return {
    ...value,
    width,
    height,
    x: Math.max(KEEP_VISIBLE - width, Math.min(value.x, viewport.width - KEEP_VISIBLE)),
    y: Math.max(0, Math.min(value.y, Math.max(0, viewport.height - 32))),
  };
}

export async function loadSettings(): Promise<Settings> {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  return coerceSettings(stored[SETTINGS_KEY]);
}

export async function saveSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
}

export async function loadKeys(): Promise<Keys> {
  const stored = await chrome.storage.local.get(KEYS_KEY);
  return coerceKeys(stored[KEYS_KEY]);
}

export async function saveKeys(keys: Keys): Promise<void> {
  await chrome.storage.local.set({ [KEYS_KEY]: keys });
}

export async function loadGeometry(): Promise<Geometry> {
  const stored = await chrome.storage.local.get(GEOMETRY_KEY);
  return coerceGeometry(stored[GEOMETRY_KEY]);
}

export async function saveGeometry(geometry: Geometry): Promise<void> {
  await chrome.storage.local.set({ [GEOMETRY_KEY]: geometry });
}
