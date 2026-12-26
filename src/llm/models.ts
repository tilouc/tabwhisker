// what each provider is called, what model to start on, and which key a request
// should travel with. the model field is free text everywhere; the lists below
// are only the datalist the settings tab offers.

import type { ChromeAiStatus } from './chrome-ai';
import type { ProviderId } from '~/shared/types';

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  anthropic: 'anthropic (claude)',
  openai: 'openai (gpt)',
  google: 'google (gemini)',
  custom: 'custom (local / api)',
  'chrome-ai': 'chrome ai (gemini nano)',
};

export const DEFAULT_MODELS: Record<ProviderId, string> = {
  anthropic: 'claude-opus-5-5',
  openai: 'gpt-6.2-sol',
  google: 'gemini-4-hydrogen',
  custom: 'llama3.2-vision',
  'chrome-ai': 'gemini-nano',
};

export const DEFAULT_CUSTOM_BASE_URL = 'http://localhost:11434/v1';

export const CUSTOM_ENDPOINT_PRESETS = [
  {
    id: 'ollama',
    label: 'ollama',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'llama3.2-vision',
  },
  {
    id: 'lmstudio',
    label: 'lm studio',
    baseUrl: 'http://localhost:1234/v1',
    defaultModel: 'qwen2.5-vl-7b',
  },
  {
    id: 'openrouter',
    label: 'openrouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'anthropic/claude-sonnet-4',
  },
  {
    id: 'groq',
    label: 'groq',
    baseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'meta-llama/llama-4-scout-17b-16e-instruct',
  },
] as const;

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
  custom: [
    'llama3.2-vision',
    'qwen2.5vl:7b',
    'gemma3:12b',
    'deepseek-chat',
    'mistral-small-3.1',
    'anthropic/claude-sonnet-4',
    'meta-llama/llama-4-scout-17b-16e-instruct',
  ],
  'chrome-ai': ['gemini-nano'],
};

/** where a user goes to mint a key, linked from the settings tab. */
export const KEY_CONSOLES: Record<ProviderId, string> = {
  anthropic: 'https://platform.claude.com/settings/keys',
  openai: 'https://platform.openai.com/api-keys',
  google: 'https://aistudio.google.com/apikey',
  custom: 'https://openrouter.ai/keys',
  'chrome-ai': 'https://developer.chrome.com/docs/ai/built-in',
};

function isLocalHostname(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.local')
  );
}

function isBlockedEndpointHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  // block wildcard bind address (0.0.0.0-day) and cloud/link-local metadata endpoints.
  if (host === '0.0.0.0' || host === '::' || host === '0:0:0:0:0:0:0:0') return true;
  if (host.startsWith('169.254.') || host.startsWith('fe80:')) return true;
  if (host === 'metadata.google.internal' || host === 'metadata.goog' || host === 'fd00:ec2::254') {
    return true;
  }
  return false;
}

/**
 * validates and normalizes an OpenAI-compatible endpoint base URL.
 * requires HTTPS for remote hosts (so API keys never travel over cleartext HTTP);
 * permits HTTP only for local/loopback servers (Ollama, LM Studio, vLLM, *.local).
 */
export function normalizeBaseUrl(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (parsed.username || parsed.password) return '';
    if (isBlockedEndpointHost(parsed.hostname)) return '';
    if (parsed.protocol === 'http:' && !isLocalHostname(parsed.hostname)) return '';
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

/** true for loopback / local mDNS servers (Ollama, LM Studio, vLLM) that require no API key. */
export function isLocalBaseUrl(raw: string | undefined): boolean {
  const normalized = normalizeBaseUrl(raw);
  if (!normalized) return false;
  try {
    return isLocalHostname(new URL(normalized).hostname);
  } catch {
    return false;
  }
}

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

/** resolves the optional fast/cheap model for autofill & refine, falling back to the main model. */
export function fastModelFor(
  models: Partial<Record<ProviderId, string>>,
  fastModels: Partial<Record<ProviderId, string>> | undefined,
  provider: ProviderId,
): string {
  const chosen = fastModels?.[provider]?.trim();
  return chosen || modelFor(models, provider);
}

export function keyFor(keys: Partial<Record<ProviderId, string>>, provider: ProviderId): string {
  return keys[provider]?.trim() ?? '';
}

export function hasKey(
  keys: Partial<Record<ProviderId, string>>,
  provider: ProviderId,
  customBaseUrl?: string,
): boolean {
  if (provider === 'chrome-ai') return true;
  if (keyFor(keys, provider).length > 0) return true;
  if (provider === 'custom' && isLocalBaseUrl(customBaseUrl)) return true;
  return false;
}

export type ProviderReadinessStatus =
  | 'ready'
  | 'needs-key'
  | 'checking'
  | 'download'
  | 'unavailable';

export type ProviderNotice = 'none' | 'add-key' | 'download-chrome-ai';

export interface ProviderReadiness {
  status: ProviderReadinessStatus;
  showConnectedDot: boolean;
  notice: ProviderNotice;
}

export function providerReadiness(
  keys: Partial<Record<ProviderId, string>>,
  provider: ProviderId,
  customBaseUrl?: string,
  chromeAiStatus?: ChromeAiStatus | null,
): ProviderReadiness {
  if (provider === 'chrome-ai') {
    if (chromeAiStatus === 'available') {
      return { status: 'ready', showConnectedDot: true, notice: 'none' };
    }
    if (chromeAiStatus === 'downloadable' || chromeAiStatus === 'downloading') {
      return { status: 'download', showConnectedDot: false, notice: 'download-chrome-ai' };
    }
    if (chromeAiStatus === 'unavailable') {
      return { status: 'unavailable', showConnectedDot: false, notice: 'add-key' };
    }
    return { status: 'checking', showConnectedDot: false, notice: 'none' };
  }
  if (hasKey(keys, provider, customBaseUrl)) {
    return { status: 'ready', showConnectedDot: true, notice: 'none' };
  }
  return { status: 'needs-key', showConnectedDot: false, notice: 'add-key' };
}

/**
 * an advisory shape check, so a key pasted into the wrong provider is caught
 * before a round trip. it never blocks saving: providers do rename prefixes.
 */
export function looksLikeKey(provider: ProviderId, key: string): boolean {
  const value = key.trim();
  if (provider === 'chrome-ai') return true;
  if (provider === 'custom') return value.length >= 6;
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
