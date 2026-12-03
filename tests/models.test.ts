import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MODELS,
  hasKey,
  keyFor,
  KEY_CONSOLES,
  looksLikeKey,
  maskKey,
  modelFor,
  MODEL_SUGGESTIONS,
  PROVIDER_LABELS,
  supportsEffort,
} from '~/llm/models';
import { findPrice } from '~/shared/pricing';
import { PROVIDERS } from '~/shared/types';

describe('provider tables', () => {
  it('cover every provider', () => {
    for (const provider of PROVIDERS) {
      expect(PROVIDER_LABELS[provider]).toBeTruthy();
      expect(DEFAULT_MODELS[provider]).toBeTruthy();
      expect(MODEL_SUGGESTIONS[provider].length).toBeGreaterThan(0);
      expect(KEY_CONSOLES[provider]).toMatch(/^https:\/\//);
    }
  });

  it('offers the default as one of the suggestions', () => {
    for (const provider of PROVIDERS) {
      expect(MODEL_SUGGESTIONS[provider]).toContain(DEFAULT_MODELS[provider]);
    }
  });

  it('knows the price of every default, so cost shows out of the box', () => {
    for (const provider of PROVIDERS) {
      expect(findPrice(provider, DEFAULT_MODELS[provider]), provider).not.toBeNull();
    }
  });
});

describe('supportsEffort', () => {
  it('is on for anthropic only, per the spec', () => {
    expect(supportsEffort('anthropic')).toBe(true);
    expect(supportsEffort('openai')).toBe(false);
    expect(supportsEffort('google')).toBe(false);
  });
});

describe('modelFor', () => {
  it('uses what the user typed', () => {
    expect(modelFor({ anthropic: 'claude-haiku-5-5' }, 'anthropic')).toBe('claude-haiku-5-5');
  });

  it('falls back to the default when the field is blank or missing', () => {
    expect(modelFor({ anthropic: '   ' }, 'anthropic')).toBe(DEFAULT_MODELS.anthropic);
    expect(modelFor({}, 'google')).toBe(DEFAULT_MODELS.google);
  });
});

describe('keyFor / hasKey', () => {
  const keys = { anthropic: 'sk-ant-abc', openai: '   ', google: '' };

  it('picks the key belonging to the chosen provider', () => {
    expect(keyFor(keys, 'anthropic')).toBe('sk-ant-abc');
    expect(keyFor(keys, 'openai')).toBe('');
    expect(keyFor({}, 'google')).toBe('');
  });

  it('treats whitespace as no key at all', () => {
    expect(hasKey(keys, 'anthropic')).toBe(true);
    expect(hasKey(keys, 'openai')).toBe(false);
    expect(hasKey(keys, 'google')).toBe(false);
  });

  it('keeps each provider key separate, so switching provider loses nothing', () => {
    const both = { anthropic: 'sk-ant-one', openai: 'sk-two' };
    expect(keyFor(both, 'anthropic')).toBe('sk-ant-one');
    expect(keyFor(both, 'openai')).toBe('sk-two');
  });
});

describe('looksLikeKey', () => {
  it('recognises each provider shape', () => {
    expect(looksLikeKey('anthropic', `sk-ant-api03-${'x'.repeat(30)}`)).toBe(true);
    expect(looksLikeKey('openai', `sk-proj-${'x'.repeat(30)}`)).toBe(true);
    expect(looksLikeKey('google', `AIza${'x'.repeat(30)}`)).toBe(true);
  });

  it('catches a key pasted under the wrong provider', () => {
    expect(looksLikeKey('openai', `AIza${'x'.repeat(30)}`)).toBe(false);
    expect(looksLikeKey('google', `sk-ant-api03-${'x'.repeat(30)}`)).toBe(false);
  });

  it('is unconvinced by something far too short', () => {
    expect(looksLikeKey('anthropic', 'sk-ant-')).toBe(false);
    expect(looksLikeKey('openai', '')).toBe(false);
  });

  it('accepts an anthropic key as an openai-shaped one, since both start sk-', () => {
    // the check is advisory: it warns, it never blocks saving.
    expect(looksLikeKey('openai', `sk-ant-api03-${'x'.repeat(30)}`)).toBe(true);
  });
});

describe('maskKey', () => {
  it('shows just enough to tell two keys apart', () => {
    expect(maskKey('sk-ant-api03-abcdefghijklmnop')).toBe('sk-ant…mnop');
  });

  it('gives nothing away for a short or empty value', () => {
    expect(maskKey('')).toBe('');
    expect(maskKey('  ')).toBe('');
    expect(maskKey('sk-abc')).toBe('••••••');
  });
});
