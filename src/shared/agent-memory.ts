// Local per-domain tips ("gotchas") memory for Tabwhisker's browser agent.
// Stored strictly locally in chrome.storage.local with secret/PII refusal and
// injection defusal; never stores sensitive values or arbitrary site scripts.

import { defusePageText } from './agent-safety';
import { looksLikeSensitiveValue } from './site-cache';
import { normalizeBlockedDomain } from './site-guard';

export const AGENT_GOTCHAS_KEY = 'agent-domain-gotchas';
export const MAX_GOTCHA_DOMAINS = 60;
export const MAX_GOTCHAS_PER_DOMAIN = 4;
export const MAX_GOTCHA_CHARS = 160;

export interface DomainGotchaEntry {
  note: string;
  at: number;
}

export type DomainGotchaStore = Record<string, DomainGotchaEntry[]>;

function isForbiddenKey(key: string): boolean {
  return key === '__proto__' || key === 'constructor' || key === 'prototype';
}

function sanitizeGotchaNote(rawNote: string, secrets?: ReadonlySet<string>): string {
  const cleaned = defusePageText(String(rawNote ?? ''))
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_GOTCHA_CHARS);
  if (cleaned.length < 8) return '';
  if (looksLikeSensitiveValue(cleaned)) return '';
  if (secrets) {
    for (const s of secrets) {
      if (s.length >= 6 && cleaned.includes(s)) return '';
    }
  }
  return cleaned;
}

export function coerceDomainGotchas(raw: unknown): DomainGotchaStore {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: DomainGotchaStore = Object.create(null);
  const entries: { host: string; list: DomainGotchaEntry[]; latestAt: number }[] = [];

  for (const [rawHost, value] of Object.entries(raw as Record<string, unknown>)) {
    if (isForbiddenKey(rawHost) || !Array.isArray(value)) continue;
    const host = normalizeBlockedDomain(rawHost);
    if (!host) continue;

    const seen = new Set<string>();
    const list: DomainGotchaEntry[] = [];
    for (const item of value) {
      if (!item || typeof item !== 'object') continue;
      const candidate = item as Partial<DomainGotchaEntry>;
      const note = sanitizeGotchaNote(candidate.note ?? '');
      if (!note) continue;
      const lower = note.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      const at = typeof candidate.at === 'number' && Number.isFinite(candidate.at) ? candidate.at : 0;
      list.push({ note, at });
    }
    if (!list.length) continue;
    list.sort((a, b) => b.at - a.at);
    const capped = list.slice(0, MAX_GOTCHAS_PER_DOMAIN);
    entries.push({ host, list: capped, latestAt: capped[0]!.at });
  }

  entries.sort((a, b) => b.latestAt - a.latestAt);
  for (const entry of entries.slice(0, MAX_GOTCHA_DOMAINS)) {
    out[entry.host] = entry.list;
  }
  return { ...out };
}

export function recordDomainGotcha(
  store: DomainGotchaStore,
  rawHost: string,
  rawNote: string,
  secrets?: ReadonlySet<string>,
  now = Date.now(),
): { next: DomainGotchaStore; saved: boolean } {
  const host = normalizeBlockedDomain(rawHost);
  if (!host || isForbiddenKey(host)) return { next: store, saved: false };
  const note = sanitizeGotchaNote(rawNote, secrets);
  if (!note) return { next: store, saved: false };

  const current = Array.isArray(store[host]) ? store[host] : [];
  const lower = note.toLowerCase();
  const filtered = current.filter((entry) => entry.note.toLowerCase() !== lower);
  const updatedList = [{ note, at: now }, ...filtered].slice(0, MAX_GOTCHAS_PER_DOMAIN);

  const merged: DomainGotchaStore = coerceDomainGotchas({
    ...store,
    [host]: updatedList,
  });
  return { next: merged, saved: true };
}

export function lookupDomainGotchas(rawHost: string, store: DomainGotchaStore): string[] {
  const host = normalizeBlockedDomain(rawHost);
  if (!host || !store) return [];

  const out: string[] = [];
  const seen = new Set<string>();
  const collect = (entries: DomainGotchaEntry[] | undefined) => {
    if (!entries) return;
    for (const entry of entries) {
      const lower = entry.note.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      out.push(entry.note);
      if (out.length >= MAX_GOTCHAS_PER_DOMAIN) return;
    }
  };

  if (Object.prototype.hasOwnProperty.call(store, host)) {
    collect(store[host]);
  }
  if (out.length < MAX_GOTCHAS_PER_DOMAIN) {
    const parts = host.split('.');
    for (let i = 1; i < parts.length - 1; i += 1) {
      const parent = parts.slice(i).join('.');
      if (Object.prototype.hasOwnProperty.call(store, parent)) {
        collect(store[parent]);
        if (out.length >= MAX_GOTCHAS_PER_DOMAIN) break;
      }
    }
  }
  return out;
}

export async function loadDomainGotchas(): Promise<DomainGotchaStore> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return {};
  try {
    const stored = await chrome.storage.local.get(AGENT_GOTCHAS_KEY);
    return coerceDomainGotchas(stored[AGENT_GOTCHAS_KEY]);
  } catch {
    return {};
  }
}

export async function saveDomainGotchas(store: DomainGotchaStore): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  try {
    await chrome.storage.local.set({ [AGENT_GOTCHAS_KEY]: coerceDomainGotchas(store) });
  } catch {
    // Ignore storage write errors
  }
}
