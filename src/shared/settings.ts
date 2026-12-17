// user settings and where they live.
//
// everything sits in chrome.storage.local, never sync: an api key has no
// business being replicated through a google account. the keys are held per
// provider so switching provider does not throw the other two away.

import { DEFAULT_CUSTOM_BASE_URL, DEFAULT_MODELS, normalizeBaseUrl } from '~/llm/models';
import { DEFAULT_ACCENT, normalizeHex } from './accent';
import {
  coerceSiteRules,
  isAgentMode,
  siteOfUrl,
  type AgentMode,
  type SiteRuleEntry,
} from './agent-safety';
import {
  isAutofillMode,
  isAutofillScope,
  type AutofillMode,
  type AutofillScope,
} from './autofill';
import { isUiLanguage, type UiLanguage } from './i18n';
import { coerceShortcuts, DEFAULT_SHORTCUTS, type ShortcutMap } from './shortcuts';
import { sanitizeBlockedDomains } from './site-guard';
import { isEffort, isProviderId, PROVIDERS, type Effort, type ProviderId } from './types';

export type ThemeMode = 'dark' | 'light';

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'dark' || value === 'light';
}

export interface AutofillProfile {
  id: string;
  name: string;
  content: string;
  /** optional allowed hostnames; empty/omitted means available on all sites. */
  allowedDomains?: string[];
}

export const PROFILE_TEMPLATES: readonly { name: string; content: string }[] = [
  {
    name: 'personal',
    content: 'Name: \nEmail: \nPhone: \nCity: \nTone: friendly and concise',
  },
  {
    name: 'work',
    content: 'Name: \nRole: \nCompany: \nEmail: \nLinkedIn: \nTone: professional and direct',
  },
  {
    name: 'qa test',
    content:
      'Name: Camille Laurent\nEmail: camille.qa@example.com\nPhone: 5550192834\nCity: Paris\nAddress: 42 Rue de Rivoli, 75004 Paris',
  },
];

export interface Settings {
  provider: ProviderId;
  /** free text per provider, so any id the key can reach works. */
  models: Record<ProviderId, string>;
  /** optional fast/low-latency model per provider used for autofill & in-place refine. */
  fastModels: Partial<Record<ProviderId, string>>;
  /** base URL for OpenAI-compatible `custom` provider (Ollama, LM Studio, OpenRouter, Groq…). */
  customBaseUrl: string;
  effort: Effort;
  /** preferred language when writing code, e.g. `python`. */
  codeLanguage: string;
  /** `auto` matches the language of the page or question. */
  replyLanguage: string;
  /** localized interface chrome language across 9 built-in locales. */
  uiLanguage: UiLanguage;
  /** interface color theme: `dark` or `light`. */
  theme: ThemeMode;
  accent: string;
  /** `suggest` shows borders + Tab/button accept; `auto` fills immediately; `off` disables DOM snapshots. */
  autofillMode: AutofillMode;
  /** default scope for the UI autofill button: `viewport` (visible area) or `page` (entire scrollable page). */
  autofillDefaultScope: AutofillScope;
  /** suggestion border opacity on the page: 0 (fully transparent) to 1. */
  autofillOverlayOpacity: number;
  /** press Tab on the page to accept active autofill suggestions. */
  autofillTabToAccept: boolean;
  /** show bottom-right page status & error alert toasts during autofill / undo. */
  autofillStatusAlerts: boolean;
  /** automatically screenshot the active tab when running solve/autofill with no queued shots. */
  autoCapture: boolean;
  /** fast autofill: DOM+text without heavy screenshot + low reasoning effort when fields are readable. */
  autofillFastMode: boolean;
  /** learn & replay non-sensitive form field mappings locally (0 ms / 0 token) with LLM self-healing. */
  siteCacheEnabled: boolean;
  /** active local user profile/memory (mirrored from the selected persona in `profiles`). */
  autofillProfile: string;
  /** local selectable personas (e.g. default, personal, work, qa test). */
  profiles: AutofillProfile[];
  /** id of the currently selected persona in `profiles`. */
  activeProfileId: string;
  /** opt-in chrome.debugger CDP fallback for inputs that reject synthetic DOM events (local CDP build). */
  trustedInputCdp: boolean;
  /** user-editable keyboard shortcuts for direct page actions and overlay controls. */
  shortcuts: ShortcutMap;
  /** extra user-blocked domains where tabwhisker never reads, captures, or autofills. */
  blockedDomains: string[];
  /** default permission mode for the autonomous browser agent: `ask` (confirm writes) or `auto`. */
  agentMode: AgentMode;
  /** glowing control border around pages while the browser agent is actively working. */
  agentPageBorder: boolean;
  /** optional hex color for the control border; empty follows Tabwhisker's accent color. */
  agentBorderColor: string;
  /** temporary orange highlight around the element the agent clicks or edits (~1.2s). */
  agentHighlightActions: boolean;
  /** block navigating to literal IPs and private/local network hosts unless explicitly allowed. */
  agentBlockPrivateIps: boolean;
  /** maximum turns per agent task before stopping with a summary (0 = unlimited, or 5..100). */
  agentMaxTurns: number;
  /** whether the first-use Auto mode notice has been dismissed. */
  agentAutoNoticeShown: boolean;
  /** optional global custom instructions sent to every agent run (max 1500 chars). */
  agentCustomInstructions: string;
  /** per-site allow / ask / block rules for the browser agent. */
  siteRules: Record<string, SiteRuleEntry>;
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
  codeLanguage: 'python',
  replyLanguage: 'auto',
  uiLanguage: 'en',
  theme: 'dark',
  accent: DEFAULT_ACCENT,
  autofillMode: 'suggest',
  autofillDefaultScope: 'page',
  autofillOverlayOpacity: 0.85,
  autofillTabToAccept: true,
  autofillStatusAlerts: true,
  autoCapture: true,
  autofillFastMode: true,
  siteCacheEnabled: true,
  autofillProfile: '',
  profiles: [{ id: 'default', name: 'default', content: '' }],
  activeProfileId: 'default',
  trustedInputCdp: false,
  shortcuts: { ...DEFAULT_SHORTCUTS },
  blockedDomains: [],
  agentMode: 'ask',
  agentPageBorder: true,
  agentBorderColor: '',
  agentHighlightActions: true,
  agentBlockPrivateIps: false,
  agentMaxTurns: 25,
  agentAutoNoticeShown: false,
  agentCustomInstructions: '',
  siteRules: {},
};

export const DEFAULT_KEYS: Keys = {
  anthropic: '',
  openai: '',
  google: '',
  custom: '',
  'chrome-ai': '',
};

/** resolves the active control-border color (custom hex override, or Tabwhisker's own accent). */
export function resolveAgentBorderColor(
  settings: Pick<Settings, 'accent' | 'agentBorderColor'>,
): string {
  return (
    normalizeHex(settings.agentBorderColor) ??
    normalizeHex(settings.accent) ??
    DEFAULT_SETTINGS.accent
  );
}

/** returns true when a profile has no domain restriction or matches `pageUrl`'s canonical host. */
export function profileMatchesUrl(
  profile: Pick<AutofillProfile, 'allowedDomains'>,
  pageUrl?: string,
): boolean {
  const allowed = profile.allowedDomains;
  if (!allowed || allowed.length === 0) return true;
  const host = siteOfUrl(pageUrl);
  if (!host) return false;
  return allowed.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/** resolves the active persona's text cleanly across both legacy and multi-profile settings. */
export function activeProfileText(
  settings: Pick<Settings, 'autofillProfile' | 'profiles' | 'activeProfileId'>,
  pageUrl?: string,
): string {
  const active = settings.profiles?.find((p) => p.id === settings.activeProfileId);
  if (active) {
    if (pageUrl !== undefined && !profileMatchesUrl(active, pageUrl)) return '';
    return active.content;
  }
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
/** the window may fade a long way, but never to the point of being unfindable. */
export const MIN_OPACITY = 0.1;

export type ResizeEdge = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** stored json is user-editable and may predate a release, so nothing is trusted. */
export function coerceSettings(raw: unknown): Settings {
  const input = (raw ?? {}) as Partial<Settings>;
  const models = (input.models ?? {}) as Partial<Record<ProviderId, string>>;
  const rawFastModels = (input.fastModels ?? {}) as Partial<Record<ProviderId, string>>;
  const text = (value: unknown, fallback: string) =>
    typeof value === 'string' && value.trim() ? value.trim() : fallback;
  const bool = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback);
  const unit = (value: unknown, fallback: number) =>
    typeof value === 'number' && Number.isFinite(value) ? clamp(value, 0, 1) : fallback;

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
      ? input.autofillProfile.slice(0, 2000)
      : DEFAULT_SETTINGS.autofillProfile;

  let profiles: AutofillProfile[] = [];
  if (Array.isArray(input.profiles)) {
    const seenIds = new Set<string>();
    for (const rawProfile of input.profiles.slice(0, 12)) {
      if (!rawProfile || typeof rawProfile !== 'object') continue;
      const p = rawProfile as Partial<AutofillProfile>;
      const id = typeof p.id === 'string' && p.id.trim() ? p.id.trim().slice(0, 40) : '';
      const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 32) : '';
      const content = typeof p.content === 'string' ? p.content.slice(0, 2000) : '';
      if (!id || !name || seenIds.has(id)) continue;
      seenIds.add(id);
      const allowedDomains = sanitizeBlockedDomains(p.allowedDomains).slice(0, 20);
      profiles.push({
        id,
        name,
        content,
        ...(allowedDomains.length > 0 ? { allowedDomains } : {}),
      });
    }
  }
  if (!profiles.length) {
    profiles = [{ id: 'default', name: 'default', content: legacyProfile }];
  }
  const activeProfileId =
    typeof input.activeProfileId === 'string' &&
    profiles.some((p) => p.id === input.activeProfileId)
      ? input.activeProfileId
      : profiles[0]!.id;
  const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? profiles[0]!;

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
    codeLanguage: text(input.codeLanguage, DEFAULT_SETTINGS.codeLanguage),
    replyLanguage: text(input.replyLanguage, DEFAULT_SETTINGS.replyLanguage),
    uiLanguage: isUiLanguage(input.uiLanguage) ? input.uiLanguage : DEFAULT_SETTINGS.uiLanguage,
    theme: isThemeMode(input.theme) ? input.theme : DEFAULT_SETTINGS.theme,
    accent:
      normalizeHex(typeof input.accent === 'string' ? input.accent : '') ?? DEFAULT_SETTINGS.accent,
    autofillMode: isAutofillMode(input.autofillMode)
      ? input.autofillMode
      : DEFAULT_SETTINGS.autofillMode,
    autofillDefaultScope: isAutofillScope(input.autofillDefaultScope)
      ? input.autofillDefaultScope
      : DEFAULT_SETTINGS.autofillDefaultScope,
    autofillOverlayOpacity: unit(
      input.autofillOverlayOpacity,
      DEFAULT_SETTINGS.autofillOverlayOpacity,
    ),
    autofillTabToAccept: bool(input.autofillTabToAccept, DEFAULT_SETTINGS.autofillTabToAccept),
    autofillStatusAlerts: bool(input.autofillStatusAlerts, DEFAULT_SETTINGS.autofillStatusAlerts),
    autoCapture: bool(input.autoCapture, DEFAULT_SETTINGS.autoCapture),
    autofillFastMode: bool(input.autofillFastMode, DEFAULT_SETTINGS.autofillFastMode),
    siteCacheEnabled: bool(input.siteCacheEnabled, DEFAULT_SETTINGS.siteCacheEnabled),
    autofillProfile: activeProfile.content,
    profiles,
    activeProfileId,
    trustedInputCdp: bool(input.trustedInputCdp, DEFAULT_SETTINGS.trustedInputCdp),
    shortcuts: coerceShortcuts(input.shortcuts),
    blockedDomains: sanitizeBlockedDomains(input.blockedDomains),
    agentMode: isAgentMode(input.agentMode) ? input.agentMode : DEFAULT_SETTINGS.agentMode,
    agentPageBorder: bool(input.agentPageBorder, DEFAULT_SETTINGS.agentPageBorder),
    agentBorderColor:
      typeof input.agentBorderColor === 'string' && input.agentBorderColor.trim()
        ? (normalizeHex(input.agentBorderColor) ?? '')
        : '',
    agentHighlightActions: bool(input.agentHighlightActions, DEFAULT_SETTINGS.agentHighlightActions),
    agentBlockPrivateIps: bool(input.agentBlockPrivateIps, DEFAULT_SETTINGS.agentBlockPrivateIps),
    agentMaxTurns:
      typeof input.agentMaxTurns === 'number' && Number.isFinite(input.agentMaxTurns)
        ? input.agentMaxTurns === 0
          ? 0
          : Math.round(clamp(input.agentMaxTurns, 5, 100))
        : DEFAULT_SETTINGS.agentMaxTurns,
    agentAutoNoticeShown: bool(input.agentAutoNoticeShown, DEFAULT_SETTINGS.agentAutoNoticeShown),
    agentCustomInstructions:
      typeof input.agentCustomInstructions === 'string'
        ? input.agentCustomInstructions.slice(0, 1500)
        : DEFAULT_SETTINGS.agentCustomInstructions,
    siteRules: coerceSiteRules(input.siteRules),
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

let cachedSettings: Settings | null = null;
let cachedKeys: Keys | null = null;
let cachedGeometry: Geometry | null = null;
let settingsInFlight: Promise<Settings> | null = null;
let keysInFlight: Promise<Keys> | null = null;
let boundStorageOnChanged: unknown = null;

function cloneSettings(s: Settings): Settings {
  const siteRules: Record<string, SiteRuleEntry> = {};
  for (const [k, v] of Object.entries(s.siteRules)) siteRules[k] = { ...v };
  return {
    ...s,
    models: { ...s.models },
    fastModels: { ...s.fastModels },
    profiles: s.profiles.map((p) => ({ ...p })),
    shortcuts: { ...s.shortcuts },
    blockedDomains: [...s.blockedDomains],
    siteRules,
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
