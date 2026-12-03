// what each provider is called, what model to start on, and which key a request
// should travel with. the model field is free text everywhere; the lists below
// are only the datalist the settings tab offers.

import type { ProviderId } from '~/shared/types';

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  anthropic: 'anthropic (claude)',
  openai: 'openai (gpt)',
  google: 'google (gemini)',
};

export const DEFAULT_MODELS: Record<ProviderId, string> = {
  anthropic: 'claude-opus-5-5',
  openai: 'gpt-6.2-sol',
  google: 'gemini-4-hydrogen',
};

/** suggestions only — anything the key can reach will work. */
export const MODEL_SUGGESTIONS: Record<ProviderId, string[]> = {
  anthropic: [
    'claude-opus-5-5',
    'claude-sonnet-5-5',
    'claude-haiku-5-5',
    'claude-fable-5-2',
    'claude-opus-5',
    'claude-sonnet-4-6',
  ],
  openai: ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6-luna', 'gpt-5.5', 'gpt-5.4-mini'],
  google: [
    'gemini-4-hydrogen',
    'gemini-4-neon',
    'gemini-4-carbon',
    'gemini-3.8-flash',
    'gemini-3.5-flash-lite',
  ],
};

/** where a user goes to mint a key, linked from the settings tab. */
export const KEY_CONSOLES: Record<ProviderId, string> = {
  anthropic: 'https://platform.claude.com/settings/keys',
  openai: 'https://platform.openai.com/api-keys',
  google: 'https://aistudio.google.com/apikey',
};

/**
 * only anthropic exposes a reasoning-effort dial in this extension, so the
 * control is hidden for the other two rather than shown doing nothing.
 */
export function supportsEffort(provider: ProviderId): boolean {
  return provider === 'anthropic';
}

export function modelFor(models: Partial<Record<ProviderId, string>>, provider: ProviderId): string {
  const chosen = models[provider]?.trim();
  return chosen || DEFAULT_MODELS[provider];
}

export function keyFor(keys: Partial<Record<ProviderId, string>>, provider: ProviderId): string {
  return keys[provider]?.trim() ?? '';
}

export function hasKey(keys: Partial<Record<ProviderId, string>>, provider: ProviderId): boolean {
  return keyFor(keys, provider).length > 0;
}

/**
 * an advisory shape check, so a key pasted into the wrong provider is caught
 * before a round trip. it never blocks saving: providers do rename prefixes.
 */
export function looksLikeKey(provider: ProviderId, key: string): boolean {
  const value = key.trim();
  if (value.length < 20) return false;
  switch (provider) {
    case 'anthropic':
      return value.startsWith('sk-ant-');
    case 'openai':
      return value.startsWith('sk-');
    case 'google':
      return value.startsWith('AIza');
  }
}

/** never print a key back to the user in full. */
export function maskKey(key: string): string {
  const value = key.trim();
  if (!value) return '';
  if (value.length <= 10) return '•'.repeat(value.length);
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}
