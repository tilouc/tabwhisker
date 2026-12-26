import { describe, expect, it } from 'vitest';
import {
  coerceShortcuts,
  DEFAULT_SHORTCUTS,
  formatShortcutDisplay,
  matchesShortcut,
  normalizeShortcut,
  shortcutFromKeyEvent,
} from '~/shared/shortcuts';

describe('normalizeShortcut', () => {
  it('canonicalizes modifier order and casing', () => {
    expect(normalizeShortcut('shift+alt+f')).toBe('Alt+Shift+F');
    expect(normalizeShortcut('cmd+shift+ctrl+space')).toBe('Ctrl+Shift+Meta+Space');
    expect(normalizeShortcut('esc')).toBe('Escape');
    expect(normalizeShortcut('tab')).toBe('Tab');
  });

  it('rejects empty and modifier-only inputs', () => {
    expect(normalizeShortcut('')).toBe('');
    expect(normalizeShortcut('Alt+Shift')).toBe('');
    expect(normalizeShortcut(null)).toBe('');
  });
});

describe('coerceShortcuts', () => {
  it('preserves explicit empty strings (unbound) and replaces junk with defaults', () => {
    const out = coerceShortcuts({
      autofillPage: 'alt+shift+p',
      capture: '',
      circleSelect: 'Shift',
    });
    expect(out.autofillPage).toBe('Alt+Shift+P');
    expect(out.capture).toBe('');
    expect(out.circleSelect).toBe(DEFAULT_SHORTCUTS.circleSelect);
    expect(out.acceptSuggestion).toBe('Tab');
    expect(DEFAULT_SHORTCUTS.autofillPage).toBe('Alt+Shift+F');
  });

  it('migrates old default fill shortcut (Alt+Shift+G) to new default (Alt+Shift+F)', () => {
    const migrated = coerceShortcuts({
      autofill: 'Alt+Shift+F',
      autofillPage: 'Alt+Shift+G',
    });
    expect(migrated.autofillPage).toBe('Alt+Shift+F');
    expect('autofill' in migrated).toBe(false);
  });

  it('keeps a custom user-chosen fill shortcut instead of overwriting it', () => {
    const custom = coerceShortcuts({ autofillPage: 'Ctrl+Alt+K' });
    expect(custom.autofillPage).toBe('Ctrl+Alt+K');
    expect(coerceShortcuts({ autofillPage: '' }).autofillPage).toBe('');
  });
});

describe('shortcutFromKeyEvent & matchesShortcut', () => {
  it('handles macOS Alt+Shift physical Key codes cleanly', () => {
    // on macOS Option+Shift+F yields event.key === 'Ï' while event.code === 'KeyF'
    const macEvent = {
      key: 'Ï',
      code: 'KeyF',
      ctrlKey: false,
      altKey: true,
      shiftKey: true,
      metaKey: false,
    };
    expect(shortcutFromKeyEvent(macEvent)).toBe('Alt+Shift+F');
    expect(matchesShortcut(macEvent, 'Alt+Shift+F')).toBe(true);
    expect(matchesShortcut(macEvent, 'Alt+Shift+W')).toBe(false);
  });

  it('respects logical letters on AZERTY / non-QWERTY layouts before physical codes', () => {
    // on French AZERTY, pressing Alt+Shift+A reports key='A' and physical code='KeyQ',
    // and pressing Alt+Shift+W reports key='W' and physical code='KeyZ'.
    const azertyA = {
      key: 'A',
      code: 'KeyQ',
      ctrlKey: false,
      altKey: true,
      shiftKey: true,
      metaKey: false,
    };
    const azertyW = {
      key: 'W',
      code: 'KeyZ',
      ctrlKey: false,
      altKey: true,
      shiftKey: true,
      metaKey: false,
    };
    expect(shortcutFromKeyEvent(azertyA)).toBe('Alt+Shift+A');
    expect(matchesShortcut(azertyA, 'Alt+Shift+A')).toBe(true);
    expect(shortcutFromKeyEvent(azertyW)).toBe('Alt+Shift+W');
    expect(matchesShortcut(azertyW, 'Alt+Shift+W')).toBe(true);
    expect(matchesShortcut(azertyW, 'Alt+Shift+Z')).toBe(false);
  });

  it('falls back to Digit code for unshifted AZERTY number keys', () => {
    const azerty1 = {
      key: '&',
      code: 'Digit1',
      ctrlKey: false,
      altKey: true,
      shiftKey: false,
      metaKey: false,
    };
    expect(shortcutFromKeyEvent(azerty1)).toBe('Alt+1');
  });

  it('matches bare Tab and Escape cleanly', () => {
    const tabEvent = {
      key: 'Tab',
      code: 'Tab',
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
    };
    expect(matchesShortcut(tabEvent, 'Tab')).toBe(true);
    expect(matchesShortcut({ ...tabEvent, shiftKey: true }, 'Tab')).toBe(false);
  });

  it('ignores modifier-only keydown events', () => {
    expect(
      shortcutFromKeyEvent({
        key: 'Alt',
        code: 'AltLeft',
        ctrlKey: false,
        altKey: true,
        shiftKey: false,
        metaKey: false,
      }),
    ).toBeNull();
  });
});

describe('formatShortcutDisplay', () => {
  it('formats bindings in tabwhisker lowercase style', () => {
    expect(formatShortcutDisplay('Alt+Shift+F')).toBe('alt+shift+f');
    expect(formatShortcutDisplay('Escape')).toBe('esc');
    expect(formatShortcutDisplay('')).toBe('not set');
  });
});
