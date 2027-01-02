import { describe, expect, it } from 'vitest';
import {
  catSparksColor,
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
  it('preserves explicit empty strings (unbound), replaces junk with defaults, and drops removed ids', () => {
    expect(DEFAULT_SHORTCUTS).toEqual({ toggleWindow: 'Alt+Shift+W' });
    expect(coerceShortcuts({ toggleWindow: 'alt+shift+p' })).toEqual({ toggleWindow: 'Alt+Shift+P' });
    expect(coerceShortcuts({ toggleWindow: '' })).toEqual({ toggleWindow: '' });
    expect(coerceShortcuts({ toggleWindow: 'Shift' })).toEqual({ toggleWindow: 'Alt+Shift+W' });
    const cleaned = coerceShortcuts({
      toggleWindow: 'Alt+Shift+W',
      catAction: 'Alt+C',
      capture: 'Alt+Shift+S',
      autofillPage: 'Alt+Shift+F',
    });
    expect(cleaned).toEqual({ toggleWindow: 'Alt+Shift+W' });
    expect('catAction' in cleaned).toBe(false);
    expect('capture' in cleaned).toBe(false);
    expect('autofillPage' in cleaned).toBe(false);
  });
});

describe('shortcutFromKeyEvent & matchesShortcut', () => {
  it('handles macOS Alt+Shift physical Key codes cleanly', () => {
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
  it('formats bindings in tabwhisker spaced lowercase style', () => {
    expect(formatShortcutDisplay('Alt+Shift+W')).toBe('alt + shift + w');
    expect(formatShortcutDisplay('Escape')).toBe('esc');
    expect(formatShortcutDisplay('')).toBe('not set');
  });
});

describe('catSparksColor', () => {
  it('uses #ec1470 for the default accent and the user accent otherwise', () => {
    expect(catSparksColor('#d42675')).toBe('#ec1470');
    expect(catSparksColor('#D42675')).toBe('#ec1470');
    expect(catSparksColor('#1c9c9c')).toBe('#1c9c9c');
  });
});
