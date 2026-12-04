// pure keyboard shortcut parsing, canonicalization, event matching, and
// metadata for every user-editable tabwhisker command. zero DOM/chrome
// dependencies so every rule is unit-tested directly under vitest.

export const SHORTCUT_IDS = [
  'autofill',
  'circleSelect',
  'toggleWindow',
  'solve',
  'capture',
  'reset',
  'acceptSuggestion',
  'dismissSuggestion',
  'undoAutofill',
] as const;

export type ShortcutId = (typeof SHORTCUT_IDS)[number];

export type ShortcutMap = Record<ShortcutId, string>;

export interface ShortcutMeta {
  id: ShortcutId;
  label: string;
  hint: string;
  /** global chrome manifest command name, when one is also registered. */
  chromeCommand?: string;
  /** single unmodified keys (like Tab / Escape) are allowed for active-overlay controls. */
  allowBareKey: boolean;
}

export const SHORTCUT_META: readonly ShortcutMeta[] = [
  {
    id: 'autofill',
    label: 'autofill page (direct)',
    hint: 'runs directly on the page without opening the window.',
    chromeCommand: 'autofill',
    allowBareKey: false,
  },
  {
    id: 'circleSelect',
    label: 'circle to select',
    hint: 'draw around any region or element to crop & ask.',
    allowBareKey: false,
  },
  {
    id: 'toggleWindow',
    label: 'show / hide window',
    hint: 'opens or hides the floating window.',
    chromeCommand: 'toggle-window',
    allowBareKey: false,
  },
  {
    id: 'solve',
    label: 'capture & solve',
    hint: 'opens the window and solves or debugs the current tab.',
    chromeCommand: 'solve',
    allowBareKey: false,
  },
  {
    id: 'capture',
    label: 'screenshot tab',
    hint: 'queues a screenshot of the active tab.',
    chromeCommand: 'capture',
    allowBareKey: false,
  },
  {
    id: 'reset',
    label: 'start over',
    hint: 'clears screenshots, suggestions, and answer.',
    chromeCommand: 'reset',
    allowBareKey: false,
  },
  {
    id: 'acceptSuggestion',
    label: 'accept suggestion',
    hint: 'fills focused field (or all) when suggestions are active.',
    allowBareKey: true,
  },
  {
    id: 'dismissSuggestion',
    label: 'dismiss suggestions',
    hint: 'clears active suggestion borders and ghost text.',
    allowBareKey: true,
  },
  {
    id: 'undoAutofill',
    label: 'undo autofill',
    hint: 'restores the last autofill directly on the page.',
    allowBareKey: false,
  },
] as const;

export const DEFAULT_SHORTCUTS: ShortcutMap = {
  autofill: 'Alt+Shift+F',
  circleSelect: 'Alt+Shift+C',
  toggleWindow: 'Alt+Shift+W',
  solve: 'Alt+Shift+A',
  capture: 'Alt+Shift+S',
  reset: 'Alt+Shift+X',
  acceptSuggestion: 'Tab',
  dismissSuggestion: 'Escape',
  undoAutofill: 'Alt+Shift+Z',
};

const MODIFIER_ORDER = ['Ctrl', 'Alt', 'Shift', 'Meta'] as const;
const MODIFIER_KEYS = new Set(['control', 'ctrl', 'alt', 'option', 'shift', 'meta', 'command', 'cmd', 'os']);

function normalizeKnownKey(raw: string): string | null {
  if (raw === ' ') return 'Space';
  const token = raw.trim();
  if (!token) return null;
  const lower = token.toLowerCase();
  if (MODIFIER_KEYS.has(lower)) return null;

  if (lower === 'esc' || lower === 'escape') return 'Escape';
  if (lower === 'tab') return 'Tab';
  if (lower === 'enter' || lower === 'return') return 'Enter';
  if (lower === 'space' || lower === 'spacebar') return 'Space';
  if (lower === 'backspace') return 'Backspace';
  if (lower === 'delete' || lower === 'del') return 'Delete';
  if (lower === 'arrowup' || lower === 'up') return 'ArrowUp';
  if (lower === 'arrowdown' || lower === 'down') return 'ArrowDown';
  if (lower === 'arrowleft' || lower === 'left') return 'ArrowLeft';
  if (lower === 'arrowright' || lower === 'right') return 'ArrowRight';

  if (/^f([1-9]|1[0-2])$/i.test(token)) return token.toUpperCase();
  if (/^[a-z0-9]$/i.test(token)) return token.toUpperCase();
  return null;
}

function normalizeKeyToken(raw: string): string | null {
  const known = normalizeKnownKey(raw);
  if (known) return known;
  const token = raw.trim();
  if (token.length === 1) return token;
  return null;
}

/**
 * normalizes a shortcut string into canonical `Ctrl+Alt+Shift+Meta+<Key>` form.
 * returns `''` if empty/invalid (e.g. modifier-only).
 */
export function normalizeShortcut(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  const parts = trimmed.split('+').map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return '';

  const mods = new Set<(typeof MODIFIER_ORDER)[number]>();
  let mainKey: string | null = null;

  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'ctrl' || lower === 'control') mods.add('Ctrl');
    else if (lower === 'alt' || lower === 'option') mods.add('Alt');
    else if (lower === 'shift') mods.add('Shift');
    else if (lower === 'meta' || lower === 'cmd' || lower === 'command' || lower === 'os') mods.add('Meta');
    else mainKey = normalizeKeyToken(part);
  }

  if (!mainKey) return '';
  const orderedMods = MODIFIER_ORDER.filter((mod) => mods.has(mod));
  return [...orderedMods, mainKey].join('+');
}

export function coerceShortcuts(raw: unknown): ShortcutMap {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<ShortcutId, unknown>>;
  const out = { ...DEFAULT_SHORTCUTS };
  for (const id of SHORTCUT_IDS) {
    const candidate = input[id];
    if (candidate === '') {
      out[id] = '';
    } else if (typeof candidate === 'string') {
      const normalized = normalizeShortcut(candidate);
      if (normalized) out[id] = normalized;
    }
  }
  return out;
}

export interface KeyEventLike {
  key: string;
  code?: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
}

function keyFromEvent(event: KeyEventLike): string | null {
  // prefer logical ASCII letters/digits/named keys first so AZERTY, QWERTZ,
  // and other non-QWERTY layouts match the actual key on the cap.
  const known = normalizeKnownKey(event.key);
  if (known) return known;

  // fall back to physical key codes when modifiers produce dead/accented chars
  // (e.g. macOS Option+Shift+F -> 'Ï') or unshifted AZERTY number row ('&').
  if (event.code) {
    const letter = /^Key([A-Z])$/.exec(event.code);
    if (letter) return letter[1]!;
    const digit = /^Digit([0-9])$/.exec(event.code);
    if (digit) return digit[1]!;
    if (event.code === 'Space') return 'Space';
  }
  return normalizeKeyToken(event.key);
}

/** builds a canonical shortcut string from a live KeyboardEvent, or null if modifier-only. */
export function shortcutFromKeyEvent(event: KeyEventLike): string | null {
  const key = keyFromEvent(event);
  if (!key) return null;
  const parts: string[] = [];
  if (event.ctrlKey) parts.push('Ctrl');
  if (event.altKey) parts.push('Alt');
  if (event.shiftKey) parts.push('Shift');
  if (event.metaKey) parts.push('Meta');
  parts.push(key);
  return parts.join('+');
}

/** true when a KeyboardEvent matches a configured shortcut string. */
export function matchesShortcut(event: KeyEventLike, binding: string): boolean {
  const normalized = normalizeShortcut(binding);
  if (!normalized) return false;
  const pressed = shortcutFromKeyEvent(event);
  return pressed === normalized;
}

/** lowercase UI display string matching tabwhisker's visual style. */
export function formatShortcutDisplay(binding: string): string {
  const normalized = normalizeShortcut(binding);
  if (!normalized) return 'not set';
  return normalized
    .split('+')
    .map((part) => (part === 'Escape' ? 'esc' : part.toLowerCase()))
    .join('+');
}
