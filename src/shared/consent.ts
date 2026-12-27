// Explicit user consent gate required before tabwhisker reads any page,
// watches form fields, runs AI requests, or writes user data to storage.

export const CONSENT_KEY = 'consent';
export const CURRENT_CONSENT_VERSION = 1;
export const PRIVACY_URL = 'https://github.com/tilouc/tabwhisker/blob/main/PRIVACY.md';

export interface ConsentRecord {
  version: number;
  date: string;
}

export function coerceConsent(raw: unknown): ConsentRecord | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const candidate = raw as Partial<ConsentRecord>;
  if (candidate.version !== CURRENT_CONSENT_VERSION) return null;
  if (typeof candidate.date !== 'string' || !candidate.date.trim()) return null;
  const parsed = Date.parse(candidate.date);
  if (!Number.isFinite(parsed)) return null;
  return { version: CURRENT_CONSENT_VERSION, date: candidate.date };
}

export function hasValidConsent(raw: unknown): boolean {
  return coerceConsent(raw) !== null;
}

export async function loadConsent(): Promise<ConsentRecord | null> {
  try {
    const stored = await chrome.storage.local.get(CONSENT_KEY);
    return coerceConsent(stored[CONSENT_KEY]);
  } catch {
    return null;
  }
}

export async function isConsented(): Promise<boolean> {
  return (await loadConsent()) !== null;
}

export async function grantConsent(now: Date = new Date()): Promise<ConsentRecord> {
  const record: ConsentRecord = {
    version: CURRENT_CONSENT_VERSION,
    date: now.toISOString(),
  };
  await chrome.storage.local.set({ [CONSENT_KEY]: record });
  return record;
}

export async function revokeConsent(): Promise<void> {
  await chrome.storage.local.remove(CONSENT_KEY);
}
