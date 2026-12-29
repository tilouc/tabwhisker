import { describe, expect, it } from 'vitest';
import {
  catSparksColor,
  coerceShortcuts,
  computeWaveStep,
  createAltCGate,
  DEFAULT_SHORTCUTS,
  formatKeyLabel,
  formatShortcutDisplay,
  matchesShortcut,
  normalizeShortcut,
  shortcutFromKeyEvent,
} from '~/shared/shortcuts';
import { coerceSettings, DEFAULT_SETTINGS } from '~/shared/settings';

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
      catAction: 'alt+shift+p',
      capture: '',
      circleSelect: 'Shift',
    });
    expect(out.catAction).toBe('Alt+Shift+P');
    expect(out.capture).toBe('');
    expect(out.circleSelect).toBe(DEFAULT_SHORTCUTS.circleSelect);
    expect(out.acceptSuggestion).toBe('Tab');
    expect(DEFAULT_SHORTCUTS.catAction).toBe('Alt+C');
    expect(DEFAULT_SHORTCUTS.editSuggestion).toBe('Alt+K');
  });

  it('migrates old default fill shortcuts (Alt+Shift+G / Alt+Shift+F) to Alt+C', () => {
    expect(coerceShortcuts({ autofillPage: 'Alt+Shift+G' }).catAction).toBe('Alt+C');
    expect(coerceShortcuts({ autofillPage: 'Alt+Shift+F' }).catAction).toBe('Alt+C');
    expect('autofillPage' in coerceShortcuts({ autofillPage: 'Alt+Shift+F' })).toBe(false);
    expect('autofill' in coerceShortcuts({ autofill: 'Alt+Shift+F' })).toBe(false);
  });

  it('moves a custom saved autofillPage shortcut to catAction', () => {
    const custom = coerceShortcuts({ autofillPage: 'Ctrl+Alt+J' });
    expect(custom.catAction).toBe('Ctrl+Alt+J');
    expect(coerceShortcuts({ catAction: '' }).catAction).toBe('');
    expect(coerceShortcuts({ catAction: 'Alt+X', autofillPage: 'Ctrl+Alt+J' }).catAction).toBe('Alt+X');
  });

  it('defaults catProactive to true and honors explicit false', () => {
    expect(DEFAULT_SETTINGS.catProactive).toBe(true);
    expect(coerceSettings({}).catProactive).toBe(true);
    expect(coerceSettings({ catProactive: false }).catProactive).toBe(false);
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
  it('formats bindings in tabwhisker spaced lowercase style', () => {
    expect(formatShortcutDisplay('Alt+C')).toBe('alt + c');
    expect(formatShortcutDisplay('Alt+Shift+W')).toBe('alt + shift + w');
    expect(formatShortcutDisplay('Escape')).toBe('esc');
    expect(formatShortcutDisplay('')).toBe('not set');
    expect(formatKeyLabel('Alt+C')).toBe('alt + c');
    expect(formatKeyLabel('Alt+K')).toBe('alt + k');
    expect(formatKeyLabel('Tab')).toBe('tab');
    expect(formatKeyLabel('Escape')).toBe('esc');
  });
});

describe('catSparksColor, wave timing, and alt+c repeat gate', () => {
  it('uses #ec1470 for the default accent and the user accent otherwise', () => {
    expect(catSparksColor('#d42675')).toBe('#ec1470');
    expect(catSparksColor('#D42675')).toBe('#ec1470');
    expect(catSparksColor('#1c9c9c')).toBe('#1c9c9c');
  });

  it('caps total wave duration at 1200ms', () => {
    expect(computeWaveStep(1, 50)).toBe(0);
    expect(computeWaveStep(6, 50)).toBe(50);
    expect(computeWaveStep(30, 50)).toBeCloseTo(1200 / 29, 4);
    expect(computeWaveStep(14, 60)).toBe(60);
    expect(computeWaveStep(25, 60)).toBeCloseTo(1200 / 24, 4);
  });

  it('blocks held alt+c until cats are out AND 400ms passed since last ignored call', () => {
    let now = 1000;
    const gate = createAltCGate(() => now);
    gate.markArmyShown();
    // Cats not ready yet: ignored and pushes deadline forward.
    expect(gate.tryConfirm()).toBe(false);
    gate.markArmyReady();
    // Only 0ms since last ignored call.
    expect(gate.tryConfirm()).toBe(false);
    // Repeated calls every 250ms keep resetting the 400ms cooldown.
    for (let i = 0; i < 8; i += 1) {
      now += 250;
      expect(gate.tryConfirm()).toBe(false);
    }
    now += 399;
    expect(gate.tryConfirm()).toBe(false);
    now += 400;
    expect(gate.tryConfirm()).toBe(true);
  });
});
