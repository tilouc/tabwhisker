// local deterministic site cache + self-healing playbooks (Stagehand pattern).
//
// remembers non-sensitive form field mappings per site (origin + normalized path)
// in chrome.storage.local so recurring SaaS forms (CRM, job applications, expense
// forms) fill in 0 ms / 0 tokens. if the site renames or adds a field, or a cached
// action fails, tabwhisker falls back to the LLM and self-heals the cached rule.

import {
  isSensitiveField,
  type AutofillAction,
  type AutofillOp,
  type AutofillPlan,
  type DomSnapshot,
  type FieldKind,
  type SnapshotField,
} from './autofill';
import {
  classifyPageCategory,
  evaluatePageSafety,
  isPageCategory,
  type PageCategory,
} from './site-guard';

export const SITE_CACHE_KEY = 'site-cache';
export const MAX_CACHED_SITES = 60;
const MAX_RULES_PER_SITE = 40;
const MAX_CACHED_VALUE_LEN = 120;

export interface CachedFieldRule {
  op: AutofillOp;
  /** dynamic slot bound to the active persona/profile (e.g. `email`, `first_name`). */
  profileSlot?: string;
  /** static short value (scoped to `profileId` when not bound to a profile slot). */
  value?: string;
  /** persona/profile ID this static rule was learned under. */
  profileId?: string;
  updatedAt: number;
}

export interface SitePlaybook {
  siteKey: string;
  category?: PageCategory;
  rules: Record<string, CachedFieldRule>;
  updatedAt: number;
  hits: number;
}

export type SiteCacheMap = Record<string, SitePlaybook>;

const CACHEABLE_KINDS = new Set<FieldKind>([
  'text',
  'textarea',
  'select',
  'combobox',
  'radio',
  'checkbox',
  'switch',
  'date',
  'time',
  'range',
]);

/** kinds that MUST all be covered for a 0-token cache replay (otherwise self-heal via LLM). */
const REQUIRED_COVERAGE_KINDS = new Set<FieldKind>([
  'text',
  'textarea',
  'select',
  'combobox',
  'date',
  'time',
  'range',
]);

const CACHEABLE_OPS = new Set<AutofillOp>([
  'fill',
  'select',
  'combobox-select',
  'check',
  'uncheck',
]);

const UUID_SEG_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NUMERIC_SEG_RE = /^\d+$/;
const LONG_HEX_SEG_RE = /^[0-9a-f]{16,}$/i;
const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SECRET_VALUE_RE =
  /(?:\bsk-ant-[A-Za-z0-9_-]{8,}|\bsk-[A-Za-z0-9_-]{12,}|\bAIza[0-9A-Za-z_-]{16,}|\bgh[pousr]_[A-Za-z0-9_]{16,}|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}|\bBearer\s+[A-Za-z0-9._~+/=-]{12,})/i;

function isSafeRecordKey(key: string): boolean {
  return Boolean(key) && !UNSAFE_OBJECT_KEYS.has(key);
}

function passesLuhn(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

/** detects payment cards (Luhn), API keys, Bearer tokens, and JWTs so they are never persisted in site cache. */
export function looksLikeSensitiveValue(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (SECRET_VALUE_RE.test(trimmed)) return true;
  if (/^[\d\s-]{13,23}$/.test(trimmed)) {
    const digits = trimmed.replace(/[\s-]/g, '');
    if (digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) return true;
  }
  return false;
}

/** normalizes an http(s) URL into a reusable per-form site key (`origin + normalizedPath`). */
export function siteKeyForUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const segments = parsed.pathname
      .split('/')
      .filter(Boolean)
      .map((seg) => {
        if (NUMERIC_SEG_RE.test(seg) || UUID_SEG_RE.test(seg) || LONG_HEX_SEG_RE.test(seg)) {
          return ':id';
        }
        return seg.toLowerCase();
      });
    return `${parsed.origin}/${segments.join('/')}`;
  } catch {
    return null;
  }
}

function normToken(raw: string | undefined): string {
  return (raw ?? '')
    .toLowerCase()
    .replace(/[*•:]+/g, ' ')
    .replace(/\((?:required|optional|obligatoire|facultatif)\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64);
}

/** stable semantic signature for a form field (independent of volatile DOM indices). */
export function fieldSignature(field: Pick<SnapshotField, 'kind' | 'section' | 'group' | 'label'>): string {
  return `${field.kind}|${normToken(field.section)}|${normToken(field.group)}|${normToken(field.label)}`;
}

const PROFILE_KEY_ALIASES: Record<string, string> = {
  name: 'name',
  'full name': 'name',
  nom: 'name',
  'nom complet': 'name',
  'first name': 'first_name',
  firstname: 'first_name',
  prenom: 'first_name',
  'prénom': 'first_name',
  'last name': 'last_name',
  lastname: 'last_name',
  surname: 'last_name',
  'nom de famille': 'last_name',
  email: 'email',
  'e-mail': 'email',
  mail: 'email',
  phone: 'phone',
  mobile: 'phone',
  tel: 'phone',
  telephone: 'phone',
  'téléphone': 'phone',
  company: 'company',
  organization: 'company',
  entreprise: 'company',
  societe: 'company',
  'société': 'company',
  role: 'role',
  title: 'role',
  poste: 'role',
  job: 'role',
  linkedin: 'linkedin',
  github: 'github',
  website: 'website',
  portfolio: 'website',
  city: 'city',
  ville: 'city',
  country: 'country',
  pays: 'country',
  address: 'address',
  adresse: 'address',
};

let lastProfileInput: string | null = null;
let lastProfileFacts: Map<string, string> | null = null;

/** extracts structured key -> value facts from a free-form or `Key: Value` user profile. */
export function extractProfileFacts(profileText: string): Map<string, string> {
  if (lastProfileInput === profileText && lastProfileFacts) {
    return new Map(lastProfileFacts);
  }
  const facts = new Map<string, string>();
  const trimmed = profileText.trim();
  if (!trimmed) {
    lastProfileInput = profileText;
    lastProfileFacts = facts;
    return new Map();
  }

  // 1. structured `Key: Value` lines or comma/semicolon segments.
  for (const rawLine of trimmed.split(/[\n;]+/)) {
    const match = /^\s*([a-zA-ZÀ-ÿ][a-zA-ZÀ-ÿ _-]{1,24})\s*[:=]\s*(.+?)\s*$/.exec(rawLine);
    if (!match) continue;
    const key = match[1]!.toLowerCase().replace(/\s+/g, ' ').trim();
    const val = match[2]!.trim();
    const slot = PROFILE_KEY_ALIASES[key];
    if (slot && val && val.length <= MAX_CACHED_VALUE_LEN && !facts.has(slot)) {
      facts.set(slot, val);
    }
  }

  // 2. derive first_name / last_name from full `name` when not set explicitly.
  const fullName = facts.get('name');
  if (fullName) {
    const parts = fullName.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      if (!facts.has('first_name')) facts.set('first_name', parts[0]!);
      if (!facts.has('last_name')) facts.set('last_name', parts.slice(1).join(' '));
    }
  }

  // 3. inline email / LinkedIn / GitHub URL detection for prose profiles.
  if (!facts.has('email')) {
    const emailMatch = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i.exec(trimmed);
    if (emailMatch) facts.set('email', emailMatch[0]);
  }
  if (!facts.has('linkedin')) {
    const liMatch = /https?:\/\/(?:www\.)?linkedin\.com\/in\/[^\s,;)]+/i.exec(trimmed);
    if (liMatch) facts.set('linkedin', liMatch[0]);
  }
  if (!facts.has('github')) {
    const ghMatch = /https?:\/\/(?:www\.)?github\.com\/[^\s,;)]+/i.exec(trimmed);
    if (ghMatch) facts.set('github', ghMatch[0]);
  }

  lastProfileInput = profileText;
  lastProfileFacts = facts;
  return new Map(facts);
}

function findMatchingProfileSlot(value: string, facts: Map<string, string>): string | undefined {
  const needle = value.trim().toLowerCase();
  if (!needle) return undefined;
  for (const [slot, factVal] of facts.entries()) {
    if (factVal.trim().toLowerCase() === needle) return slot;
  }
  return undefined;
}

/** updates (or creates) a local site playbook from successfully applied form actions. */
export function learnPlaybookActions(
  existing: SitePlaybook | undefined,
  snapshot: DomSnapshot,
  appliedActions: readonly AutofillAction[],
  profileText: string,
  profileId: string,
  now = Date.now(),
): SitePlaybook | null {
  const siteKey = siteKeyForUrl(snapshot.url);
  if (!siteKey || !appliedActions.length) return null;

  // Never learn playbooks on blocked sites, quizzes, or one-off emails.
  const safety = evaluatePageSafety({
    url: snapshot.url,
    title: snapshot.title,
    pageText: snapshot.pageText,
    fields: snapshot.fields,
    hasCaptchaFrame: snapshot.hasCaptchaFrame,
    hasPasswordOnlyForm: snapshot.hasPasswordOnlyForm,
  });
  if (!safety.allowSiteCache) return null;

  const fieldsByIndex = new Map(snapshot.fields.map((f) => [f.index, f]));
  const facts = extractProfileFacts(profileText);
  const nextRules: Record<string, CachedFieldRule> = Object.create(null);
  if (existing?.rules) {
    for (const [key, rule] of Object.entries(existing.rules)) {
      if (isSafeRecordKey(key)) nextRules[key] = rule;
    }
  }
  let learnedCount = 0;

  for (const action of appliedActions) {
    if (!CACHEABLE_OPS.has(action.op)) continue;
    const field = fieldsByIndex.get(action.index);
    if (!field || !CACHEABLE_KINDS.has(field.kind)) continue;
    if (!field.label.trim()) continue;
    if (isSensitiveField({ label: field.label, section: field.section, group: field.group })) {
      continue;
    }

    const sig = fieldSignature(field);
    if (!isSafeRecordKey(sig)) continue;
    if (action.op === 'check' || action.op === 'uncheck') {
      nextRules[sig] = { op: action.op, profileId, updatedAt: now };
      learnedCount += 1;
      continue;
    }

    const val = (action.value ?? '').trim();
    if (!val || val.length > MAX_CACHED_VALUE_LEN || looksLikeSensitiveValue(val)) continue;
    const profileSlot = findMatchingProfileSlot(val, facts);
    nextRules[sig] = profileSlot
      ? { op: action.op, profileSlot, updatedAt: now }
      : { op: action.op, value: val, profileId, updatedAt: now };
    learnedCount += 1;
  }

  if (learnedCount === 0) return null;

  // bound per-site rule count (keep most recently updated rules).
  const entries = Object.entries(nextRules)
    .sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_RULES_PER_SITE);

  return {
    siteKey,
    category: snapshot.pageCategory ?? safety.category,
    rules: Object.fromEntries(entries),
    updatedAt: now,
    hits: existing?.hits ?? 0,
  };
}

/**
 * attempts a 0-ms, 0-token deterministic replay against a cached site playbook.
 * returns null whenever the page looks like a quiz, has newly added/renamed
 * uncached inputs, or lacks a needed profile fact — triggering automatic LLM
 * self-healing.
 */
export function buildCachedPlan(
  playbook: SitePlaybook | undefined,
  snapshot: DomSnapshot,
  profileText: string,
  profileId: string,
): AutofillPlan | null {
  if (!playbook || !snapshot.fields.length) return null;

  // quizzes / choice cards / blocked pages have dynamic or sensitive answers -> never replay statically.
  if (snapshot.fields.some((f) => f.kind === 'option')) return null;
  const safety = evaluatePageSafety({
    url: snapshot.url,
    title: snapshot.title,
    pageText: snapshot.pageText,
    fields: snapshot.fields,
    hasCaptchaFrame: snapshot.hasCaptchaFrame,
    hasPasswordOnlyForm: snapshot.hasPasswordOnlyForm,
  });
  if (!safety.allowSiteCache) return null;

  const facts = extractProfileFacts(profileText);
  const actions: AutofillAction[] = [];
  let requiredInputsSeen = 0;

  for (const field of snapshot.fields) {
    if (!CACHEABLE_KINDS.has(field.kind)) continue;
    if (isSensitiveField({ label: field.label, section: field.section, group: field.group })) {
      continue;
    }

    const isRequiredCoverage = REQUIRED_COVERAGE_KINDS.has(field.kind);
    if (isRequiredCoverage) requiredInputsSeen += 1;

    const sig = fieldSignature(field);
    const rule = isSafeRecordKey(sig) && Object.prototype.hasOwnProperty.call(playbook.rules, sig)
      ? playbook.rules[sig]
      : undefined;
    if (!rule) {
      // a new or renamed input appeared -> bail out so the LLM self-heals the form!
      if (isRequiredCoverage) return null;
      continue;
    }

    if (rule.op === 'check' || rule.op === 'uncheck') {
      if (rule.profileId && rule.profileId !== profileId) continue;
      actions.push({ op: rule.op, index: field.index, label: field.label });
      continue;
    }

    let resolvedValue: string | undefined;
    if (rule.profileSlot) {
      resolvedValue = facts.get(rule.profileSlot);
      if (!resolvedValue) {
        // active persona doesn't provide this slot -> let LLM generate or adapt.
        return null;
      }
    } else {
      if (rule.profileId && rule.profileId !== profileId) {
        if (isRequiredCoverage) return null;
        continue;
      }
      resolvedValue = rule.value;
    }

    if (!resolvedValue || looksLikeSensitiveValue(resolvedValue)) return null;
    actions.push({
      op: rule.op,
      index: field.index,
      value: resolvedValue,
      label: field.label,
    });
  }

  if (actions.length === 0) return null;
  if (requiredInputsSeen === 0 && actions.length === 0) return null;
  return { snapshotId: snapshot.snapshotId, actions };
}

export function coerceSiteCache(raw: unknown): SiteCacheMap {
  const out: SiteCacheMap = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [siteKey, rawBook] of Object.entries(raw as Record<string, unknown>)) {
    if (!isSafeRecordKey(siteKey) || siteKey.length > 240) continue;
    if (!rawBook || typeof rawBook !== 'object' || Array.isArray(rawBook)) continue;
    const book = rawBook as Partial<SitePlaybook>;
    if (typeof book.siteKey !== 'string' || book.siteKey !== siteKey) continue;
    if (!book.rules || typeof book.rules !== 'object' || Array.isArray(book.rules)) continue;
    const cleanRules: Record<string, CachedFieldRule> = {};
    for (const [sig, rawRule] of Object.entries(book.rules as Record<string, unknown>)) {
      if (!isSafeRecordKey(sig) || sig.length > 260) continue;
      if (!rawRule || typeof rawRule !== 'object' || Array.isArray(rawRule)) continue;
      const r = rawRule as Partial<CachedFieldRule>;
      if (typeof r.op !== 'string' || !CACHEABLE_OPS.has(r.op as AutofillOp)) continue;
      const updatedAt = typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : 0;
      const cleanRule: CachedFieldRule = { op: r.op as AutofillOp, updatedAt };
      if (typeof r.profileSlot === 'string' && r.profileSlot.trim() && r.profileSlot.length <= 40) {
        cleanRule.profileSlot = r.profileSlot.trim();
      }
      if (typeof r.value === 'string' && r.value.length <= MAX_CACHED_VALUE_LEN && !looksLikeSensitiveValue(r.value)) {
        cleanRule.value = r.value;
      }
      if (typeof r.profileId === 'string' && r.profileId.trim() && r.profileId.length <= 48) {
        cleanRule.profileId = r.profileId.trim();
      }
      cleanRules[sig] = cleanRule;
      if (Object.keys(cleanRules).length >= MAX_RULES_PER_SITE) break;
    }
    const category: PageCategory = isPageCategory(book.category)
      ? book.category
      : classifyPageCategory({ url: siteKey });
    out[siteKey] = {
      siteKey,
      category,
      rules: cleanRules,
      updatedAt: typeof book.updatedAt === 'number' && Number.isFinite(book.updatedAt) ? book.updatedAt : 0,
      hits: typeof book.hits === 'number' && Number.isFinite(book.hits) && book.hits >= 0 ? Math.floor(book.hits) : 0,
    };
    if (Object.keys(out).length >= MAX_CACHED_SITES) break;
  }
  return out;
}

let cachedSiteCache: SiteCacheMap | null = null;
let siteCacheInFlight: Promise<SiteCacheMap> | null = null;
let boundSiteCacheOnChanged: unknown = null;
let siteCacheWriteLock: Promise<unknown> = Promise.resolve();

function withSiteCacheLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = siteCacheWriteLock.then(fn, fn);
  siteCacheWriteLock = next.catch(() => {});
  return next;
}

function cloneSiteCache(cache: SiteCacheMap): SiteCacheMap {
  const out: SiteCacheMap = {};
  for (const [k, book] of Object.entries(cache)) {
    const rules: Record<string, CachedFieldRule> = {};
    for (const [rk, rv] of Object.entries(book.rules)) {
      rules[rk] = { ...rv };
    }
    out[k] = { ...book, rules };
  }
  return out;
}

function ensureSiteCacheL1(): boolean {
  if (typeof chrome === 'undefined' || typeof chrome.storage?.onChanged?.addListener !== 'function') {
    cachedSiteCache = null;
    siteCacheInFlight = null;
    boundSiteCacheOnChanged = null;
    return false;
  }
  if (boundSiteCacheOnChanged !== chrome.storage.onChanged) {
    boundSiteCacheOnChanged = chrome.storage.onChanged;
    cachedSiteCache = null;
    siteCacheInFlight = null;
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local') return;
      if (SITE_CACHE_KEY in changes) {
        cachedSiteCache = null;
        siteCacheInFlight = null;
      }
    });
  }
  return true;
}

export async function loadSiteCache(): Promise<SiteCacheMap> {
  const useCache = ensureSiteCacheL1();
  if (useCache && cachedSiteCache) return cloneSiteCache(cachedSiteCache);
  if (useCache && siteCacheInFlight) return cloneSiteCache(await siteCacheInFlight);
  const run = (async () => {
    try {
      const stored = await chrome.storage.local.get(SITE_CACHE_KEY);
      const coerced = coerceSiteCache(stored[SITE_CACHE_KEY]);
      if (useCache) cachedSiteCache = coerced;
      return coerced;
    } catch {
      return {};
    }
  })();
  if (useCache) {
    siteCacheInFlight = run;
    try {
      return cloneSiteCache(await run);
    } finally {
      if (siteCacheInFlight === run) siteCacheInFlight = null;
    }
  }
  return run;
}

async function saveSiteCacheUnlocked(cache: SiteCacheMap): Promise<void> {
  const entries = Object.entries(cache)
    .sort(([, a], [, b]) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_CACHED_SITES);
  const trimmed = Object.fromEntries(entries);
  try {
    await chrome.storage.local.set({ [SITE_CACHE_KEY]: trimmed });
    if (ensureSiteCacheL1()) {
      cachedSiteCache = cloneSiteCache(trimmed);
      siteCacheInFlight = null;
    }
  } catch {
    // ignore storage quota errors gracefully
  }
}

export function saveSiteCache(cache: SiteCacheMap): Promise<void> {
  return withSiteCacheLock(() => saveSiteCacheUnlocked(cache));
}

export function clearSiteCache(): Promise<void> {
  return withSiteCacheLock(async () => {
    try {
      await chrome.storage.local.remove(SITE_CACHE_KEY);
      if (ensureSiteCacheL1()) {
        cachedSiteCache = {};
        siteCacheInFlight = null;
      }
    } catch {
      // ignore
    }
  });
}

export function deleteSiteCacheEntry(siteKey: string): Promise<SiteCacheMap> {
  return withSiteCacheLock(async () => {
    const cache = await loadSiteCache();
    if (siteKey in cache) {
      delete cache[siteKey];
      await saveSiteCacheUnlocked(cache);
    }
    return cache;
  });
}

export function recordSitePlaybookLearning(
  snapshot: DomSnapshot,
  appliedActions: readonly AutofillAction[],
  profileText: string,
  profileId: string,
): Promise<boolean> {
  const siteKey = siteKeyForUrl(snapshot.url);
  if (!siteKey) return Promise.resolve(false);
  return withSiteCacheLock(async () => {
    const cache = await loadSiteCache();
    const next = learnPlaybookActions(cache[siteKey], snapshot, appliedActions, profileText, profileId);
    if (!next) return false;
    cache[siteKey] = next;
    await saveSiteCacheUnlocked(cache);
    return true;
  });
}

export function recordSiteCacheHit(siteKey: string): Promise<void> {
  return withSiteCacheLock(async () => {
    const cache = await loadSiteCache();
    const entry = cache[siteKey];
    if (!entry) return;
    entry.hits = (entry.hits ?? 0) + 1;
    entry.updatedAt = Date.now();
    await saveSiteCacheUnlocked(cache);
  });
}
