// user settings and where they live.
//
// everything sits in chrome.storage.local, never sync: an api key has no
// business being replicated through a google account. the keys are held per
// provider so switching provider does not throw the other two away.

import { DEFAULT_MODELS } from '~/llm/models';
import { isEffort, isProviderId, type Effort, type ProviderId } from './types';

export interface Settings {
  provider: ProviderId;
  /** free text per provider, so any id the key can reach works. */
  models: Record<ProviderId, string>;
  effort: Effort;
  /** preferred language for code answers, e.g. `python`. */
  codeLanguage: string;
  /** `auto` matches the language of the question. */
  replyLanguage: string;
  accent: string;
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
