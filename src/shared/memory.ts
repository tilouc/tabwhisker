// Local, cross-site memory for tabwhisker (works with zero API key and zero AI calls).
//
// Core matching, legacy profile splitting, indirect-leak redaction, and visibility
// checks are pure TypeScript with zero DOM or Chrome dependencies so most tests run
// directly against this module.

import {
  isSensitiveField,
  type AutofillAction,
  type AutofillPlan,
  type DomSnapshot,
  type SnapshotField,
} from './autofill';

export const MEMORY_KEY = 'memory';
export const OLD_SITE_CACHE_KEY = 'site-cache';
export const MAX_MEMORY_VALUE_LEN = 2000;
export const LONG_ANSWER_THRESHOLD = 100;
export const MAX_ANSWERS_PER_QUESTION = 5;
export const MAX_MEMORY_ENTRIES = 250;
export const MAX_IGNORED_SITES = 200;

export type PersonScope =
  | 'self'
  | 'emergency'
  | 'guarantor'
  | 'parent'
  | 'referee'
  | 'other';

export const PERSON_SCOPES: readonly PersonScope[] = [
  'self',
  'emergency',
  'guarantor',
  'parent',
  'referee',
  'other',
];

export interface MemoryAnswer {
  id: string;
  value: string;
  sourceDomain?: string;
  updatedAt: number;
}

export interface MemoryEntry {
  questionKey: string;
  displayLabel: string;
  personScope: PersonScope;
  answers: MemoryAnswer[];
}

export interface MemoryStore {
  entries: Record<string, MemoryEntry>;
  /** maps topLevelDomain -> questionKey -> MemoryAnswer.id */
  sitePreferences: Record<string, Record<string, string>>;
  /** top-level domains where "don't ask here again" was clicked */
  ignoredSites: string[];
}

export interface MemoryMatchContext {
  topLevelDomain?: string | null;
  allowMemory: boolean;
  /** true when the same form also contains a first-name field for the same person scope. */
  hasSiblingFirstName?: boolean;
}

export interface MemoryMatch {
  questionKey: string;
  displayLabel: string;
  personScope: PersonScope;
  answers: MemoryAnswer[];
  selectedIndex: number;
  value: string;
  isLong: boolean;
  sourceDomain?: string;
}

export interface MemoryPlanResult {
  plan: AutofillPlan | null;
  matches: MemoryMatch[];
  readyCount: number;
  unknownCount: number;
  unknownFieldIndices: number[];
}

export type FilledValueCategory =
  | 'email'
  | 'phone'
  | 'address'
  | 'long'
  | 'city'
  | 'country'
  | 'name'
  | 'role'
  | 'company'
  | 'other';

export interface FilledValueRecord {
  value: string;
  category: FilledValueCategory;
}

export interface TabFilledValues {
  memory: FilledValueRecord[];
  ai: string[];
}

export function emptyMemoryStore(): MemoryStore {
  return { entries: {}, sitePreferences: {}, ignoredSites: [] };
}

export function emptyTabFilledValues(): TabFilledValues {
  return { memory: [], ai: [] };
}

export function filledValuesSessionKey(tabId: number): string {
  return `filled-values:${tabId}`;
}

export function countMemoryAnswers(memory: MemoryStore): number {
  let total = 0;
  for (const entry of Object.values(memory.entries)) {
    total += entry.answers.length;
  }
  return total;
}

const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function isSafeRecordKey(key: string): boolean {
  return Boolean(key) && !UNSAFE_OBJECT_KEYS.has(key);
}

const SECRET_VALUE_RE =
  /(?:\bsk-ant-[A-Za-z0-9_-]{8,}|\bsk-[A-Za-z0-9_-]{12,}|\bAIza[0-9A-Za-z_-]{16,}|\bgh[pousr]_[A-Za-z0-9_]{16,}|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,}|\bBearer\s+[A-Za-z0-9._~+/=-]{12,})/i;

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

/** detects payment cards (Luhn), API keys, Bearer tokens, and JWTs so they are never persisted or suggested. */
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

/** short lowercase top-level domain from an http(s) URL (strips scheme, path, query, leading www.). */
export function topLevelDomain(rawUrl: string | undefined | null): string | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '').replace(/^www\./, '');
    return host || null;
  } catch {
    return null;
  }
}

export function isLongAnswer(value: string): boolean {
  return value.trim().length > LONG_ANSWER_THRESHOLD;
}

export function isMemoryEligibleField(
  field: Pick<SnapshotField, 'kind' | 'inputType'>,
): boolean {
  if (field.kind === 'textarea') return true;
  if (field.kind !== 'text') return false;
  const type = (field.inputType ?? '').trim().toLowerCase();
  return type === '' || type === 'text' || type === 'email' || type === 'tel' || type === 'url';
}

export function normalizeQuestion(raw: string | undefined): string {
  return (raw ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\((?:required|optional|obligatoire|facultatif)\)/gi, ' ')
    .replace(/[*•:?!,;.'"()[\]{}/\\|_+-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

const PERSON_PATTERNS: readonly { scope: Exclude<PersonScope, 'self'>; re: RegExp }[] = [
  {
    scope: 'emergency',
    re: /\b(?:emergency(?:\s+contact)?|contact\s+d\s+urgence|personne\s+a\s+contacter|en\s+cas\s+d\s+urgence|d\s+urgence|urgence)\b/,
  },
  {
    scope: 'guarantor',
    re: /\b(?:guarantor(?:\s+s)?|co\s*signer|garant(?:e)?|caution(?:\s+solidaire)?)\b/,
  },
  {
    scope: 'parent',
    re: /\b(?:parents?|father(?:\s+s)?|mother(?:\s+s)?|pere|mere|guardian|tuteur|tutrice|representant\s+legal|responsable\s+legal)\b/,
  },
  {
    scope: 'referee',
    re: /\b(?:referee(?:\s+s)?|references?|referent(?:e)?|recommandation|recommendation)\b/,
  },
  {
    scope: 'other',
    re: /\b(?:spouse|partner|conjoint(?:e)?|epou(?:x|se)|roommate|colocataire|employer|employeur|ancien\s+employeur|manager|supervisor|superviseur|responsable\s+direct|medecin|doctor|autre\s+personne|other\s+person)\b/,
  },
];

export function detectPersonScope(
  ...parts: (string | undefined)[]
): PersonScope {
  for (const raw of parts) {
    const norm = normalizeQuestion(raw);
    if (!norm) continue;
    for (const pattern of PERSON_PATTERNS) {
      if (pattern.re.test(norm)) return pattern.scope;
    }
  }
  return 'self';
}

function stripPersonPhrases(normLabel: string): string {
  let cleaned = normLabel;
  for (const pattern of PERSON_PATTERNS) {
    cleaned = cleaned.replace(new RegExp(pattern.re.source, 'g'), ' ');
  }
  return cleaned
    .replace(/\b(?:de|du|des|d|l|la|le|les|of|the|your|mon|ma|mes|votre|vos|son|sa|ses|contact)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const COMPOUND_DISQUALIFIERS: Record<string, RegExp> = {
  city: /\b(?:naissance|birth|lieu|depart|departure|destination|arrivee|arrival|ecole|school|universite|university|etablissement|entreprise|company|societe|souhaite|souhaitee|desired|target|livraison|shipping|facturation|billing)\b/,
  country: /\b(?:naissance|birth|origine|origin|nationalite|nationality|emission|issuing|livraison|shipping|facturation|billing)\b/,
  address: /\b(?:email|mail|courriel|ip|mac|url|web|site|livraison|shipping|facturation|billing|entreprise|company|societe|etablissement|ecole|school|universite|university)\b/,
  name: /\b(?:famille|last|sur|utilisateur|user|pseudo|ecole|school|universite|university|etablissement|entreprise|company|societe|employeur|organization|organisation|ville|city|pays|country|site|projet|project|fichier|file|produit|product|naissance|birth|jeune\s+fille|maiden|middle|deuxieme|second|rue|street|carte|card|facturation|billing|livraison|shipping)\b/,
  first_name: /\b(?:second|middle|deuxieme|utilisateur|user|pseudo|entreprise|company|societe|etablissement|facturation|billing|livraison|shipping)\b/,
  last_name: /\b(?:jeune\s+fille|maiden|entreprise|company|societe|etablissement|utilisateur|user|pseudo|facturation|billing|livraison|shipping)\b/,
  phone: /\b(?:urgence|emergency|fixe\s+bureau|bureau|work|entreprise|company|societe|etablissement|fax|ecole|school|universite|university)\b/,
  email: /\b(?:professionnel|professionnelle|professional|pro|work|bureau|entreprise|company|societe|etablissement|ecole|school|universite|university|secondaire|secondary|secours|recovery)\b/,
  company: /\b(?:taille|size|secteur|sector|chiffre|effectif|adresse|address|ville|city|site|web)\b/,
  role: /\b(?:souhaite|souhaitee|recherche|desired|target|vise|niveau|level|salaire|salary)\b/,
};

const SYNONYM_SLOTS: Readonly<Record<string, string>> = {
  // full name (bare `nom` / `name` handled contextually via sibling first-name field & autocomplete)
  name: 'name',
  'full name': 'name',
  'full name as on passport': 'name',
  'full name as on id': 'name',
  'your name': 'name',
  nom: 'name',
  'nom complet': 'name',
  'prenom et nom': 'name',
  'first and last name': 'name',
  'nom et prenom': 'name_last_first',
  'last and first name': 'name_last_first',
  'votre nom': 'name',
  // first name
  'first name': 'first_name',
  firstname: 'first_name',
  'given name': 'first_name',
  prenom: 'first_name',
  'votre prenom': 'first_name',
  // last name
  'last name': 'last_name',
  lastname: 'last_name',
  surname: 'last_name',
  'family name': 'last_name',
  'nom de famille': 'last_name',
  // email
  email: 'email',
  'e mail': 'email',
  mail: 'email',
  courriel: 'email',
  'email address': 'email',
  'e mail address': 'email',
  'adresse email': 'email',
  'adresse e mail': 'email',
  'adresse mail': 'email',
  'your email': 'email',
  'votre email': 'email',
  'confirm email': 'email',
  'confirm email address': 'email',
  'confirmation email': 'email',
  'confirmer email': 'email',
  'confirmer l email': 'email',
  'confirmer adresse email': 'email',
  'confirmer adresse e mail': 'email',
  'email confirmation': 'email',
  // phone
  phone: 'phone',
  'phone number': 'phone',
  mobile: 'phone',
  'mobile number': 'phone',
  'mobile phone': 'phone',
  'mobile phone number': 'phone',
  'cell phone': 'phone',
  tel: 'phone',
  telephone: 'phone',
  'telephone mobile': 'phone',
  'telephone portable': 'phone',
  'numero de telephone': 'phone',
  'numero de telephone portable': 'phone',
  'numero de telephone mobile': 'phone',
  'numero de portable': 'phone',
  'numero de tel': 'phone',
  'n de telephone': 'phone',
  portable: 'phone',
  'numero portable': 'phone',
  'num tel': 'phone',
  'num telephone': 'phone',
  'num': 'phone',
  // city
  city: 'city',
  town: 'city',
  'current city': 'city',
  ville: 'city',
  'ville actuelle': 'city',
  commune: 'city',
  // country
  country: 'country',
  pays: 'country',
  // address
  address: 'address',
  'street address': 'address',
  'home address': 'address',
  adresse: 'address',
  'adresse postale': 'address',
  'rue': 'address',
  // postal code
  'postal code': 'postal_code',
  'zip code': 'postal_code',
  zip: 'postal_code',
  postcode: 'postal_code',
  'code postal': 'postal_code',
  cp: 'postal_code',
  // links
  linkedin: 'linkedin',
  'linkedin url': 'linkedin',
  'linkedin profile': 'linkedin',
  'profil linkedin': 'linkedin',
  github: 'github',
  'github url': 'github',
  'github profile': 'github',
  'profil github': 'github',
  website: 'website',
  'web site': 'website',
  portfolio: 'website',
  'site web': 'website',
  'personal website': 'website',
  'site personnel': 'website',
  // work / study (note: bare `title` is intentionally excluded because it often means mr/mrs)
  company: 'company',
  organization: 'company',
  organisation: 'company',
  entreprise: 'company',
  societe: 'company',
  role: 'role',
  'job title': 'role',
  poste: 'role',
  'intitule du poste': 'role',
  position: 'role',
  school: 'school',
  university: 'school',
  ecole: 'school',
  universite: 'school',
  etablissement: 'school',
  'etablissement actuel': 'school',
};

const SLOT_LABELS_EN: Record<string, string> = {
  name: 'name',
  first_name: 'first name',
  last_name: 'last name',
  email: 'email',
  phone: 'phone',
  city: 'city',
  country: 'country',
  address: 'address',
  postal_code: 'postal code',
  linkedin: 'linkedin',
  github: 'github',
  website: 'website',
  company: 'company',
  role: 'role',
  school: 'school',
};

const AUTOCOMPLETE_TO_SLOT: Readonly<Record<string, string>> = {
  name: 'name',
  'given-name': 'first_name',
  'family-name': 'last_name',
  email: 'email',
  tel: 'phone',
  'tel-national': 'phone',
  url: 'website',
  'street-address': 'address',
  'address-line1': 'address',
  'address-level2': 'city',
  'postal-code': 'postal_code',
  'country-name': 'country',
  organization: 'company',
  'organization-title': 'role',
};

function resolveSlot(normText: string): string | null {
  if (!normText) return null;
  const direct = SYNONYM_SLOTS[normText];
  if (direct) return direct;
  // Strip harmless polite/question/confirm prefixes before synonym lookup.
  const stripped = normText
    .replace(
      /^(?:quel(?:le)?\s+est\s+(?:votre|ton|mon)|what\s+is\s+(?:your|my)|confirmez?\s+(?:votre|ton|le|la|l)|confirmer\s+(?:votre|ton|le|la|l)|confirm\s+(?:your|the)|confirmation\s+(?:de\s+(?:votre|l)|d)?|your|my|votre|mon|ma|enter|indiquez|saisissez|please\s+enter)\s+/,
      '',
    )
    .replace(/\s*\bas\s+on\s+(?:passport|id|identity\s+card|passeport|carte\s+d\s+identite)\b\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  const afterPrefix = SYNONYM_SLOTS[stripped];
  if (!afterPrefix) return null;
  const baseSlot = afterPrefix === 'name_last_first' ? 'name' : afterPrefix;
  const disqualifier = COMPOUND_DISQUALIFIERS[baseSlot];
  if (disqualifier && disqualifier.test(normText)) return null;
  return afterPrefix;
}

function isDisqualifiedByContext(
  slot: string,
  ...parts: (string | undefined)[]
): boolean {
  const baseSlot = slot === 'name_last_first' ? 'name' : slot;
  const disq = COMPOUND_DISQUALIFIERS[baseSlot];
  if (!disq) return false;
  for (const part of parts) {
    const norm = normalizeQuestion(part);
    if (norm && disq.test(norm)) return true;
  }
  return false;
}

function isAmbiguousBareName(normLabel: string): boolean {
  return normLabel === 'nom' || normLabel === 'name';
}

function composeFullNameMatch(
  memory: MemoryStore,
  personScope: PersonScope,
  lastFirst: boolean,
  displayLabel: string,
  domain: string | null,
): MemoryMatch | null {
  const firstEntry = memory.entries[`${personScope}:first_name`];
  const lastEntry = memory.entries[`${personScope}:last_name`];
  if (!firstEntry || !lastEntry) return null;
  const firstList = orderAnswers(firstEntry, memory, domain);
  const lastList = orderAnswers(lastEntry, memory, domain);
  const first = firstList[0];
  const last = lastList[0];
  if (!first || !last) return null;
  const fullVal = lastFirst ? `${last.value} ${first.value}` : `${first.value} ${last.value}`;
  const updatedAt = Math.max(first.updatedAt, last.updatedAt);
  const ans: MemoryAnswer = {
    id: `composed_${first.id}_${last.id}`,
    value: fullVal,
    updatedAt,
    ...(first.sourceDomain ? { sourceDomain: first.sourceDomain } : last.sourceDomain ? { sourceDomain: last.sourceDomain } : {}),
  };
  return {
    questionKey: `${personScope}:name`,
    displayLabel,
    personScope,
    answers: [ans],
    selectedIndex: 0,
    value: fullVal,
    isLong: isLongAnswer(fullVal),
    ...(ans.sourceDomain ? { sourceDomain: ans.sourceDomain } : {}),
  };
}

function resolveAutocompleteSlot(rawAutocomplete: string | undefined): string | null {
  if (!rawAutocomplete) return null;
  const tokens = rawAutocomplete.toLowerCase().trim().split(/\s+/);
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    const token = tokens[i]!;
    if (token.startsWith('section-') || token === 'shipping' || token === 'billing') continue;
    const slot = AUTOCOMPLETE_TO_SLOT[token];
    if (slot) return slot;
  }
  return null;
}

export function questionKeyForLabel(
  label: string,
  personScope: PersonScope = 'self',
): string | null {
  const norm = normalizeQuestion(label);
  if (!norm) return null;
  const candidate = personScope === 'self' ? norm : stripPersonPhrases(norm);
  const slot = resolveSlot(candidate);
  if (slot) {
    const disqualifier = COMPOUND_DISQUALIFIERS[slot];
    if (!disqualifier || !disqualifier.test(candidate)) {
      return `${personScope}:${slot}`;
    }
  }
  return `${personScope}:${norm}`;
}

export function slotCategoryForKey(questionKey: string, value: string): FilledValueCategory {
  if (isLongAnswer(value)) return 'long';
  const slot = questionKey.includes(':') ? questionKey.split(':').slice(1).join(':') : questionKey;
  if (slot === 'email' || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(value.trim())) return 'email';
  if (slot === 'phone') return 'phone';
  if (slot === 'address') return 'address';
  if (slot === 'city') return 'city';
  if (slot === 'country') return 'country';
  if (slot === 'name' || slot === 'first_name' || slot === 'last_name') return 'name';
  if (slot === 'role') return 'role';
  if (slot === 'company') return 'company';
  return 'other';
}

function isDisqualifiedForAutocomplete(normLabel: string, slot: string): boolean {
  if (!normLabel) return false;
  const disq = COMPOUND_DISQUALIFIERS[slot];
  return Boolean(disq && disq.test(normLabel));
}

function orderAnswers(
  entry: MemoryEntry,
  memory: MemoryStore,
  domain: string | null,
): MemoryAnswer[] {
  const safeAnswers = entry.answers.filter(
    (a) => a.value.trim().length > 0 && !looksLikeSensitiveValue(a.value),
  );
  if (safeAnswers.length === 0) return [];
  const sorted = [...safeAnswers].sort((a, b) => b.updatedAt - a.updatedAt);
  const preferredId =
    domain && isSafeRecordKey(domain) && isSafeRecordKey(entry.questionKey)
      ? memory.sitePreferences[domain]?.[entry.questionKey]
      : undefined;
  if (!preferredId) return sorted;
  const prefIdx = sorted.findIndex((a) => a.id === preferredId);
  if (prefIdx <= 0) return sorted;
  const [pref] = sorted.splice(prefIdx, 1);
  return [pref!, ...sorted];
}

/**
 * Primary pure test seam: receives a single field, the memory store, and page context,
 * and returns the ordered answer(s) to show or null. Knows nothing about the DOM or Chrome.
 */
export function matchFieldFromMemory(
  field: Pick<
    SnapshotField,
    'kind' | 'inputType' | 'autocomplete' | 'label' | 'section' | 'group' | 'value'
  >,
  memory: MemoryStore,
  context: MemoryMatchContext,
): MemoryMatch | null {
  if (!context.allowMemory) return null;
  if (!isMemoryEligibleField(field)) return null;
  if ((field.value ?? '').trim().length > 0) return null;
  if (
    isSensitiveField({
      tagName: field.kind === 'textarea' ? 'textarea' : 'input',
      inputType: field.inputType,
      autocomplete: field.autocomplete,
      label: field.label,
      section: field.section,
      group: field.group,
    })
  ) {
    return null;
  }

  const personScope = detectPersonScope(field.label, field.section, field.group);
  const normLabel = normalizeQuestion(field.label);
  const candidateLabel = personScope === 'self' ? normLabel : stripPersonPhrases(normLabel);
  const labelSlot = candidateLabel ? resolveSlot(candidateLabel) : null;
  const acSlot = resolveAutocompleteSlot(field.autocomplete);
  const domain = topLevelDomain(context.topLevelDomain ?? undefined) ??
    (context.topLevelDomain ? context.topLevelDomain.toLowerCase().replace(/^www\./, '') : null);

  // Determine the effective slot:
  // - for unclear bare `nom` / `name`, explicit autocomplete (`family-name`, `given-name`, `name`) wins
  // - otherwise `nom` / `name` means `last_name` when the form has a sibling first-name field, else `name` (full name)
  let effectiveSlot: string | null = labelSlot;
  if (isAmbiguousBareName(candidateLabel)) {
    if (acSlot === 'family_name' || acSlot === 'last_name' || acSlot === 'first_name' || acSlot === 'name') {
      effectiveSlot = acSlot === 'family_name' ? 'last_name' : acSlot;
    } else if (context.hasSiblingFirstName) {
      effectiveSlot = 'last_name';
    } else {
      effectiveSlot = 'name';
    }
  } else if (!effectiveSlot && acSlot) {
    effectiveSlot = acSlot;
  }

  // Respect section & group titles using the same "not me" disqualifiers as the label.
  if (effectiveSlot) {
    const checkSlot = effectiveSlot === 'name_last_first' ? 'name' : effectiveSlot;
    if (isDisqualifiedByContext(checkSlot, field.label, field.section, field.group)) {
      return null;
    }
    if (acSlot && !labelSlot && isDisqualifiedForAutocomplete(normLabel, acSlot)) {
      return null;
    }
  }

  const lastFirst = effectiveSlot === 'name_last_first';
  const lookupSlot = lastFirst ? 'name' : effectiveSlot;

  let entry: MemoryEntry | undefined;
  if (lookupSlot) {
    const key = `${personScope}:${lookupSlot}`;
    if (isSafeRecordKey(key) && Object.prototype.hasOwnProperty.call(memory.entries, key)) {
      const candidate = memory.entries[key];
      if (candidate && candidate.personScope === personScope) entry = candidate;
    }
  }

  // Check raw normalized exact label for custom saved entries when no synonym matched.
  if (!entry && normLabel && !lookupSlot) {
    const exactKey = `${personScope}:${normLabel}`;
    if (isSafeRecordKey(exactKey) && Object.prototype.hasOwnProperty.call(memory.entries, exactKey)) {
      const candidate = memory.entries[exactKey];
      if (candidate && candidate.personScope === personScope) entry = candidate;
    }
  }

  // Compose full name from first_name + last_name when a field asks for full name.
  if (lookupSlot === 'name') {
    if (lastFirst) {
      const composed = composeFullNameMatch(memory, personScope, true, field.label || 'nom et prénom', domain);
      if (composed) return composed;
    }
    if (!entry) {
      const composed = composeFullNameMatch(memory, personScope, false, field.label || 'full name', domain);
      if (composed) return composed;
    }
  }

  if (!entry) return null;
  const answers = orderAnswers(entry, memory, domain);
  if (answers.length === 0) return null;

  const first = answers[0]!;
  return {
    questionKey: entry.questionKey,
    displayLabel: entry.displayLabel,
    personScope: entry.personScope,
    answers,
    selectedIndex: 0,
    value: first.value,
    isLong: isLongAnswer(first.value),
    ...(first.sourceDomain ? { sourceDomain: first.sourceDomain } : {}),
  };
}

function isFirstNameField(
  field: Pick<SnapshotField, 'kind' | 'inputType' | 'autocomplete' | 'label' | 'section' | 'group'>,
): boolean {
  const acSlot = resolveAutocompleteSlot(field.autocomplete);
  if (acSlot === 'first_name') return true;
  const personScope = detectPersonScope(field.label, field.section, field.group);
  const normLabel = normalizeQuestion(field.label);
  const candidate = personScope === 'self' ? normLabel : stripPersonPhrases(normLabel);
  return resolveSlot(candidate) === 'first_name';
}

/** builds a local memory autofill plan; allows partial matches and counts unknown eligible fields. */
export function buildMemoryPlan(
  snapshot: DomSnapshot,
  memory: MemoryStore,
  context: MemoryMatchContext,
): MemoryPlanResult {
  if (!context.allowMemory || !snapshot.fields.length) {
    return { plan: null, matches: [], readyCount: 0, unknownCount: 0, unknownFieldIndices: [] };
  }
  const actions: AutofillAction[] = [];
  const matches: MemoryMatch[] = [];
  const unknownFieldIndices: number[] = [];

  // Detect per-person sibling first-name fields so bare `nom` / `name` resolves as last name.
  const firstNameScopes = new Set<PersonScope>();
  for (const field of snapshot.fields) {
    if (!isMemoryEligibleField(field)) continue;
    if (isFirstNameField(field)) {
      firstNameScopes.add(detectPersonScope(field.label, field.section, field.group));
    }
  }

  for (const field of snapshot.fields) {
    if (!isMemoryEligibleField(field)) continue;
    if ((field.value ?? '').trim().length > 0) continue;
    if (
      isSensitiveField({
        tagName: field.kind === 'textarea' ? 'textarea' : 'input',
        inputType: field.inputType,
        autocomplete: field.autocomplete,
        label: field.label,
        section: field.section,
        group: field.group,
      })
    ) {
      continue;
    }

    const scope = detectPersonScope(field.label, field.section, field.group);
    const match = matchFieldFromMemory(field, memory, {
      ...context,
      hasSiblingFirstName: firstNameScopes.has(scope),
    });
    if (match) {
      actions.push({
        op: 'fill',
        index: field.index,
        value: match.value,
        label: field.label,
      });
      matches.push(match);
    } else {
      unknownFieldIndices.push(field.index);
    }
  }

  return {
    plan: actions.length > 0 ? { snapshotId: snapshot.snapshotId, actions } : null,
    matches,
    readyCount: actions.length,
    unknownCount: unknownFieldIndices.length,
    unknownFieldIndices,
  };
}

let answerIdSeq = 0;

export function makeAnswerId(now = Date.now()): string {
  answerIdSeq += 1;
  const rand = Math.random().toString(36).slice(2, 8);
  return `a_${now.toString(36)}_${answerIdSeq}_${rand}`;
}

export function makeMemoryEntry(
  questionKey: string,
  displayLabel: string,
  personScope: PersonScope,
  value: string,
  now = Date.now(),
  sourceDomain?: string,
  id?: string,
): MemoryEntry {
  const answer: MemoryAnswer = {
    id: id ?? makeAnswerId(now),
    value: value.trim().slice(0, MAX_MEMORY_VALUE_LEN),
    updatedAt: now,
    ...(sourceDomain ? { sourceDomain } : {}),
  };
  return {
    questionKey,
    displayLabel: displayLabel.trim() || questionKey,
    personScope,
    answers: [answer],
  };
}

/**
 * One-time split of the legacy free-text `autofillProfile`:
 * - clear `key: value` lines belonging to `self` become `self:*` memory rows
 * - clear `key: value` lines belonging to another person (e.g. `guarantor phone:`)
 *   become that person's own row, never `self`
 * - unclear lines and free prose stay untouched in `aiNotes`
 */
export function splitLegacyProfile(
  rawProfile: string,
  now = Date.now(),
  sourceDomain?: string,
): { memory: MemoryStore; aiNotes: string } {
  const memory = emptyMemoryStore();
  const noteLines: string[] = [];
  const trimmed = (rawProfile ?? '').trim();
  if (!trimmed) return { memory, aiNotes: '' };

  const addLineEntry = (
    personScope: PersonScope,
    slot: string,
    displayLabel: string,
    value: string,
  ) => {
    const key = `${personScope}:${slot}`;
    if (!isSafeRecordKey(key)) return;
    if (Object.prototype.hasOwnProperty.call(memory.entries, key)) {
      const existing = memory.entries[key]!;
      if (existing.answers.some((a) => a.value.toLowerCase() === value.toLowerCase())) return;
      if (existing.answers.length >= MAX_ANSWERS_PER_QUESTION) return;
      existing.answers.push({
        id: makeAnswerId(now),
        value,
        updatedAt: now,
        ...(sourceDomain ? { sourceDomain } : {}),
      });
      return;
    }
    memory.entries[key] = makeMemoryEntry(key, displayLabel, personScope, value, now, sourceDomain);
  };

  for (const rawLine of trimmed.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    // Allow semicolon-separated single-line legacy profiles (e.g. "name: lea; email: lea@x.fr")
    const segments = line.includes(';') && !line.includes('://')
      ? line.split(';').map((s) => s.trim()).filter(Boolean)
      : [line];

    for (const seg of segments) {
      const kv = /^([a-zA-ZÀ-ÿ][a-zA-ZÀ-ÿ0-9 _'’-]{0,58})\s*[:=]\s*(.+?)\s*$/.exec(seg);
      if (!kv) {
        noteLines.push(seg);
        continue;
      }
      const rawKey = kv[1]!.trim();
      const val = kv[2]!.trim().slice(0, MAX_MEMORY_VALUE_LEN);
      if (!val || val.length < 2) {
        noteLines.push(seg);
        continue;
      }
      if (
        isSensitiveField({ label: rawKey }) ||
        looksLikeSensitiveValue(val)
      ) {
        // Never move secrets or passwords into memory or notes.
        continue;
      }

      const personScope = detectPersonScope(rawKey);
      const normKey = normalizeQuestion(rawKey);
      const candidate = personScope === 'self' ? normKey : stripPersonPhrases(normKey);
      const slot = resolveSlot(candidate);
      if (!slot) {
        noteLines.push(seg);
        continue;
      }
      const disqualifier = COMPOUND_DISQUALIFIERS[slot];
      if (disqualifier && disqualifier.test(candidate)) {
        noteLines.push(seg);
        continue;
      }
      const displayLabel =
        personScope === 'self' ? (SLOT_LABELS_EN[slot] ?? rawKey.toLowerCase()) : rawKey.toLowerCase();
      addLineEntry(personScope, slot, displayLabel, val);
    }
  }

  // Derive first_name / last_name ONLY when a clear `self:name` row has exactly 2 words.
  const selfName = memory.entries['self:name']?.answers[0]?.value;
  if (selfName) {
    const parts = selfName.split(/\s+/).filter(Boolean);
    if (parts.length === 2) {
      if (!memory.entries['self:first_name']) {
        addLineEntry('self', 'first_name', 'first name', parts[0]!);
      }
      if (!memory.entries['self:last_name']) {
        addLineEntry('self', 'last_name', 'last name', parts[1]!);
      }
    }
  }

  return { memory, aiNotes: noteLines.join('\n') };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildFlexibleWhitespaceRegex(value: string): RegExp | null {
  const tokens = value.trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;
  const pattern = tokens.map(escapeRegExp).join('\\s+');
  return new RegExp(pattern, 'gi');
}

function buildPhoneRegex(value: string): RegExp | null {
  const digits = value.replace(/\D/g, '');
  if (digits.length < 7) return null;
  const pattern = digits.split('').map(escapeRegExp).join('[\\s.()-]*');
  return new RegExp(pattern, 'g');
}

function redactTextValue(text: string, value: string, category: FilledValueCategory): string {
  if (!text || !value.trim()) return text;
  let out = text;
  if (category === 'phone') {
    const phoneRe = buildPhoneRegex(value);
    if (phoneRe) out = out.replace(phoneRe, '[redacted]');
  }
  const exactRe = buildFlexibleWhitespaceRegex(value);
  if (exactRe) out = out.replace(exactRe, '[redacted]');
  return out;
}

const CONTEXT_SAFE_CATEGORIES = new Set<FilledValueCategory>([
  'city',
  'country',
  'name',
  'role',
  'company',
]);

/**
 * Strips memory-filled values from outgoing AI field values, and redacts ONLY
 * emails, phone numbers, addresses, long answers (> 100 chars), and non-context
 * filled values from page text — keeping cities, countries, first names, and job
 * titles (e.g. "lille") intact. Never alters user-typed chat text.
 */
export function redactSnapshotForAi(
  snapshot: DomSnapshot,
  memory: MemoryStore,
  filled: TabFilledValues,
): DomSnapshot {
  const allFilledValues = new Set(filled.memory.map((r) => r.value.trim().toLowerCase()));
  const fields = snapshot.fields.map((field) => {
    const rawVal = field.value ?? '';
    if (!rawVal.trim()) return field;
    const lowered = rawVal.trim().toLowerCase();
    if (allFilledValues.has(lowered)) {
      return { ...field, value: '' };
    }
    let nextVal = rawVal;
    for (const rec of filled.memory) {
      nextVal = redactTextValue(nextVal, rec.value, rec.category);
    }
    return nextVal === rawVal ? field : { ...field, value: nextVal };
  });

  let pageText = snapshot.pageText;
  if (pageText) {
    // 1. Always remove emails, phone numbers, addresses, and long answers from memory.
    for (const entry of Object.values(memory.entries)) {
      for (const ans of entry.answers) {
        const cat = slotCategoryForKey(entry.questionKey, ans.value);
        if (cat === 'email' || cat === 'phone' || cat === 'address' || cat === 'long') {
          pageText = redactTextValue(pageText, ans.value, cat);
        }
      }
    }
    // 2. Also remove filled values whose category is NOT a context word (city/country/name/role/company).
    for (const rec of filled.memory) {
      if (!CONTEXT_SAFE_CATEGORIES.has(rec.category)) {
        pageText = redactTextValue(pageText, rec.value, rec.category);
      }
    }
  }

  return {
    ...snapshot,
    fields,
    ...(pageText !== undefined ? { pageText } : {}),
  };
}

/** removes fields matched by local memory (including already-filled ones) so AI only sees still-empty unmatched fields. */
export function stripMemoryMatchedFields(
  snapshot: DomSnapshot,
  memory: MemoryStore,
  context: MemoryMatchContext,
): DomSnapshot {
  const fields = snapshot.fields.filter((field) => {
    if (!isMemoryEligibleField(field)) return true;
    const probe = field.value ? { ...field, value: '' } : field;
    return matchFieldFromMemory(probe, memory, context) === null;
  });
  return { ...snapshot, fields };
}

export interface FieldVisibilityState {
  hasHiddenAttr: boolean;
  display: string;
  visibility: string;
  /** minimum effective opacity across the element and its ancestors (0..1). */
  opacity: number;
  /** viewport-relative bounding rect. */
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number };
  /** scroll offsets to convert viewport rect into document coordinates. */
  scrollX: number;
  scrollY: number;
  /** full scrollable document size. */
  documentWidth: number;
  documentHeight: number;
  /** viewport size. */
  viewportWidth: number;
  viewportHeight: number;
  clipHidden: boolean;
  /** true when the first non-tabwhisker, non-own-label element at the field's center is something else. */
  coveredByOtherElement: boolean;
}

/** pure visibility guard: rejects hidden, transparent, off-page traps, and covered fields. */
export function isFieldVisiblyFillable(state: FieldVisibilityState): boolean {
  if (state.hasHiddenAttr) return false;
  if (state.display === 'none') return false;
  if (state.visibility === 'hidden' || state.visibility === 'collapse') return false;
  if (!Number.isFinite(state.opacity) || state.opacity < 0.05) return false;
  if (state.clipHidden) return false;
  if (state.rect.width < 2 || state.rect.height < 2) return false;

  // Document-relative off-page trap check (fields further down a scrollable page stay allowed).
  const docLeft = state.rect.left + state.scrollX;
  const docTop = state.rect.top + state.scrollY;
  const docRight = state.rect.right + state.scrollX;
  const docBottom = state.rect.bottom + state.scrollY;
  const maxDocW = Math.max(state.documentWidth, state.viewportWidth) + 50;
  const maxDocH = Math.max(state.documentHeight, state.viewportHeight) + 50;
  if (docRight <= 0 || docBottom <= 0 || docLeft >= maxDocW || docTop >= maxDocH) {
    return false;
  }

  const inViewport =
    state.rect.bottom > 0 &&
    state.rect.top < state.viewportHeight &&
    state.rect.right > 0 &&
    state.rect.left < state.viewportWidth;
  if (inViewport && state.coveredByOtherElement) return false;

  return true;
}

// --- Pure CRUD helpers (also used directly by Settings and unit tests) ---

export function coerceMemoryStore(raw: unknown): MemoryStore {
  const out = emptyMemoryStore();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const input = raw as Partial<MemoryStore>;

  if (input.entries && typeof input.entries === 'object' && !Array.isArray(input.entries)) {
    for (const [key, rawEntry] of Object.entries(input.entries)) {
      if (!isSafeRecordKey(key) || key.length > 160) continue;
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) continue;
      const e = rawEntry as Partial<MemoryEntry>;
      const personScope: PersonScope =
        typeof e.personScope === 'string' && (PERSON_SCOPES as readonly string[]).includes(e.personScope)
          ? (e.personScope as PersonScope)
          : 'self';
      if (!Array.isArray(e.answers)) continue;
      const answers: MemoryAnswer[] = [];
      for (const rawAns of e.answers) {
        if (!rawAns || typeof rawAns !== 'object') continue;
        const a = rawAns as Partial<MemoryAnswer>;
        if (typeof a.id !== 'string' || !a.id.trim() || a.id.length > 80) continue;
        if (typeof a.value !== 'string') continue;
        const val = a.value.trim().slice(0, MAX_MEMORY_VALUE_LEN);
        if (val.length < 2 || looksLikeSensitiveValue(val)) continue;
        const updatedAt = typeof a.updatedAt === 'number' && Number.isFinite(a.updatedAt) ? a.updatedAt : 0;
        const sourceDomain =
          typeof a.sourceDomain === 'string' && a.sourceDomain.trim() && a.sourceDomain.length <= 200
            ? a.sourceDomain.trim().toLowerCase()
            : undefined;
        answers.push({
          id: a.id.trim(),
          value: val,
          updatedAt,
          ...(sourceDomain ? { sourceDomain } : {}),
        });
        if (answers.length >= MAX_ANSWERS_PER_QUESTION) break;
      }
      if (answers.length === 0) continue;
      out.entries[key] = {
        questionKey: key,
        displayLabel:
          typeof e.displayLabel === 'string' && e.displayLabel.trim()
            ? e.displayLabel.trim().slice(0, 120)
            : key,
        personScope,
        answers,
      };
      if (Object.keys(out.entries).length >= MAX_MEMORY_ENTRIES) break;
    }
  }

  const validAnswerIds = new Set<string>();
  for (const entry of Object.values(out.entries)) {
    for (const ans of entry.answers) validAnswerIds.add(ans.id);
  }

  if (
    input.sitePreferences &&
    typeof input.sitePreferences === 'object' &&
    !Array.isArray(input.sitePreferences)
  ) {
    for (const [domain, rawMap] of Object.entries(input.sitePreferences)) {
      if (!isSafeRecordKey(domain) || domain.length > 200) continue;
      if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) continue;
      const cleanMap: Record<string, string> = {};
      for (const [qKey, ansId] of Object.entries(rawMap)) {
        if (!isSafeRecordKey(qKey) || typeof ansId !== 'string') continue;
        if (!Object.prototype.hasOwnProperty.call(out.entries, qKey)) continue;
        if (!validAnswerIds.has(ansId)) continue;
        cleanMap[qKey] = ansId;
      }
      if (Object.keys(cleanMap).length > 0) out.sitePreferences[domain] = cleanMap;
    }
  }

  if (Array.isArray(input.ignoredSites)) {
    const seen = new Set<string>();
    for (const site of input.ignoredSites) {
      if (typeof site !== 'string') continue;
      const norm = (topLevelDomain(site) ?? site.trim().toLowerCase().replace(/^www\./, '')).slice(0, 200);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      out.ignoredSites.push(norm);
      if (out.ignoredSites.length >= MAX_IGNORED_SITES) break;
    }
  }

  return out;
}

export function upsertMemoryAnswer(
  store: MemoryStore,
  input: {
    label: string;
    value: string;
    personScope?: PersonScope;
    mode?: 'add' | 'replace';
    replaceAnswerId?: string;
    sourceDomain?: string;
    now?: number;
  },
): MemoryStore {
  const val = input.value.trim().slice(0, MAX_MEMORY_VALUE_LEN);
  if (val.length < 2 || looksLikeSensitiveValue(val)) return store;
  const label = input.label.trim();
  if (!label || isSensitiveField({ label })) return store;
  const personScope = input.personScope ?? detectPersonScope(label);
  const questionKey = questionKeyForLabel(label, personScope);
  if (!questionKey || !isSafeRecordKey(questionKey)) return store;
  const now = input.now ?? Date.now();
  const next: MemoryStore = {
    entries: { ...store.entries },
    sitePreferences: { ...store.sitePreferences },
    ignoredSites: [...store.ignoredSites],
  };

  const existing = next.entries[questionKey];
  const answer: MemoryAnswer = {
    id: input.replaceAnswerId ?? makeAnswerId(now),
    value: val,
    updatedAt: now,
    ...(input.sourceDomain ? { sourceDomain: input.sourceDomain } : {}),
  };

  if (!existing) {
    next.entries[questionKey] = {
      questionKey,
      displayLabel: label.toLowerCase(),
      personScope,
      answers: [answer],
    };
    return next;
  }

  if (input.mode === 'replace') {
    if (input.replaceAnswerId) {
      const updated = existing.answers.map((a) => (a.id === input.replaceAnswerId ? answer : a));
      next.entries[questionKey] = { ...existing, answers: updated };
    } else {
      const removedIds = new Set(existing.answers.map((a) => a.id));
      next.entries[questionKey] = { ...existing, answers: [answer] };
      pruneSitePreferencesForIds(next, removedIds);
    }
    return next;
  }

  const deduped = existing.answers.filter((a) => a.value.toLowerCase() !== val.toLowerCase());
  const nextAnswers = [answer, ...deduped].slice(0, MAX_ANSWERS_PER_QUESTION);
  const keptIds = new Set(nextAnswers.map((a) => a.id));
  const droppedIds = new Set(existing.answers.map((a) => a.id).filter((id) => !keptIds.has(id)));
  next.entries[questionKey] = { ...existing, answers: nextAnswers };
  if (droppedIds.size > 0) pruneSitePreferencesForIds(next, droppedIds);
  return next;
}

function pruneSitePreferencesForIds(store: MemoryStore, removedIds: Set<string>): void {
  const nextPrefs: Record<string, Record<string, string>> = {};
  for (const [domain, map] of Object.entries(store.sitePreferences)) {
    const clean: Record<string, string> = {};
    for (const [qKey, ansId] of Object.entries(map)) {
      if (!removedIds.has(ansId)) clean[qKey] = ansId;
    }
    if (Object.keys(clean).length > 0) nextPrefs[domain] = clean;
  }
  store.sitePreferences = nextPrefs;
}

export function deleteMemoryAnswer(
  store: MemoryStore,
  questionKey: string,
  answerId: string,
): MemoryStore {
  const existing = store.entries[questionKey];
  if (!existing) return store;
  const remaining = existing.answers.filter((a) => a.id !== answerId);
  const next: MemoryStore = {
    entries: { ...store.entries },
    sitePreferences: { ...store.sitePreferences },
    ignoredSites: [...store.ignoredSites],
  };
  if (remaining.length === 0) {
    delete next.entries[questionKey];
  } else {
    next.entries[questionKey] = { ...existing, answers: remaining };
  }
  pruneSitePreferencesForIds(next, new Set([answerId]));
  return next;
}

export function deleteMemoryEntry(store: MemoryStore, questionKey: string): MemoryStore {
  const existing = store.entries[questionKey];
  if (!existing) return store;
  const next: MemoryStore = {
    entries: { ...store.entries },
    sitePreferences: { ...store.sitePreferences },
    ignoredSites: [...store.ignoredSites],
  };
  const removedIds = new Set(existing.answers.map((a) => a.id));
  delete next.entries[questionKey];
  pruneSitePreferencesForIds(next, removedIds);
  return next;
}

export function setSitePreferredAnswer(
  store: MemoryStore,
  domain: string,
  questionKey: string,
  answerId: string,
): MemoryStore {
  const normDomain = topLevelDomain(domain) ?? domain.trim().toLowerCase().replace(/^www\./, '');
  if (!normDomain || !isSafeRecordKey(normDomain) || !isSafeRecordKey(questionKey)) return store;
  const entry = store.entries[questionKey];
  if (!entry || !entry.answers.some((a) => a.id === answerId)) return store;
  return {
    ...store,
    sitePreferences: {
      ...store.sitePreferences,
      [normDomain]: {
        ...(store.sitePreferences[normDomain] ?? {}),
        [questionKey]: answerId,
      },
    },
  };
}

export function ignoreSiteForRemember(store: MemoryStore, rawDomainOrUrl: string): MemoryStore {
  const domain = topLevelDomain(rawDomainOrUrl) ?? rawDomainOrUrl.trim().toLowerCase().replace(/^www\./, '');
  if (!domain || store.ignoredSites.includes(domain)) return store;
  return {
    ...store,
    ignoredSites: [...store.ignoredSites, domain].slice(0, MAX_IGNORED_SITES),
  };
}

export function allowSiteForRemember(store: MemoryStore, domain: string): MemoryStore {
  const norm = topLevelDomain(domain) ?? domain.trim().toLowerCase().replace(/^www\./, '');
  return {
    ...store,
    ignoredSites: store.ignoredSites.filter((s) => s !== norm),
  };
}

// --- Chrome storage adapters (local for MemoryStore, session for per-tab filled values) ---

let memoryWriteLock: Promise<unknown> = Promise.resolve();

function withMemoryLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = memoryWriteLock.then(fn, fn);
  memoryWriteLock = next.catch(() => {});
  return next;
}

export async function loadMemory(): Promise<MemoryStore> {
  try {
    const stored = await chrome.storage.local.get(MEMORY_KEY);
    return coerceMemoryStore(stored[MEMORY_KEY]);
  } catch {
    return emptyMemoryStore();
  }
}

export function saveMemory(store: MemoryStore): Promise<MemoryStore> {
  return withMemoryLock(async () => {
    const clean = coerceMemoryStore(store);
    try {
      await chrome.storage.local.set({ [MEMORY_KEY]: clean });
    } catch {
      // ignore quota error gracefully
    }
    return clean;
  });
}

export function clearMemory(): Promise<MemoryStore> {
  return withMemoryLock(async () => {
    try {
      await chrome.storage.local.remove(MEMORY_KEY);
    } catch {
      // ignore
    }
    return emptyMemoryStore();
  });
}

/**
 * One-time cleanup on upgrade:
 * - erases old AI-written `site-cache` without migrating it
 * - splits legacy `autofillProfile` once into `memory` rows + `aiNotes`
 */
export function runOneTimeLegacyUpgrade(): Promise<void> {
  return withMemoryLock(async () => {
    try {
      const stored = await chrome.storage.local.get([OLD_SITE_CACHE_KEY, 'settings', MEMORY_KEY]);
      if (OLD_SITE_CACHE_KEY in stored) {
        await chrome.storage.local.remove(OLD_SITE_CACHE_KEY);
      }
      const rawSettings = stored.settings as Record<string, unknown> | undefined;
      if (!rawSettings || typeof rawSettings !== 'object') return;
      const legacyProfile = typeof rawSettings.autofillProfile === 'string'
        ? rawSettings.autofillProfile
        : '';
      const hasLegacySiteFlag = 'siteCacheEnabled' in rawSettings;
      if (!legacyProfile.trim() && !('autofillProfile' in rawSettings) && !hasLegacySiteFlag) {
        return;
      }

      const existingMemory = coerceMemoryStore(stored[MEMORY_KEY]);
      const existingAiNotes = typeof rawSettings.aiNotes === 'string' ? rawSettings.aiNotes : '';
      let nextMemory = existingMemory;
      let nextAiNotes = existingAiNotes;

      if (legacyProfile.trim()) {
        const split = splitLegacyProfile(legacyProfile);
        if (Object.keys(existingMemory.entries).length === 0) {
          nextMemory = split.memory;
        }
        if (!existingAiNotes.trim() && split.aiNotes) {
          nextAiNotes = split.aiNotes;
        }
      }

      const nextSettings: Record<string, unknown> = { ...rawSettings, aiNotes: nextAiNotes };
      delete nextSettings.autofillProfile;
      delete nextSettings.siteCacheEnabled;
      delete nextSettings.profiles;
      delete nextSettings.activeProfileId;

      await chrome.storage.local.set({
        [MEMORY_KEY]: nextMemory,
        settings: nextSettings,
      });
    } catch {
      // ignore storage errors on boot
    }
  });
}

function coerceFilledValues(raw: unknown): TabFilledValues {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyTabFilledValues();
  const input = raw as Partial<TabFilledValues>;
  const memory: FilledValueRecord[] = [];
  if (Array.isArray(input.memory)) {
    for (const item of input.memory) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Partial<FilledValueRecord>;
      if (typeof rec.value !== 'string' || !rec.value.trim()) continue;
      const category: FilledValueCategory =
        typeof rec.category === 'string' ? (rec.category as FilledValueCategory) : 'other';
      memory.push({ value: rec.value, category });
    }
  }
  const ai: string[] = [];
  if (Array.isArray(input.ai)) {
    for (const item of input.ai) {
      if (typeof item === 'string' && item.trim()) ai.push(item);
    }
  }
  return { memory, ai };
}

/** reads per-tab filled values straight from chrome.storage.session (survives worker restarts). */
export async function loadTabFilledValues(tabId: number): Promise<TabFilledValues> {
  try {
    const key = filledValuesSessionKey(tabId);
    const stored = await chrome.storage.session.get(key);
    return coerceFilledValues(stored[key]);
  } catch {
    return emptyTabFilledValues();
  }
}

export async function recordTabFilledValues(
  tabId: number,
  patch: { memory?: FilledValueRecord[]; ai?: string[] },
): Promise<TabFilledValues> {
  const current = await loadTabFilledValues(tabId);
  const seenMem = new Set(current.memory.map((r) => `${r.category}:${r.value}`));
  const nextMem = [...current.memory];
  for (const rec of patch.memory ?? []) {
    const sig = `${rec.category}:${rec.value}`;
    if (!rec.value.trim() || seenMem.has(sig)) continue;
    seenMem.add(sig);
    nextMem.push(rec);
  }
  const seenAi = new Set(current.ai);
  const nextAi = [...current.ai];
  for (const val of patch.ai ?? []) {
    if (!val.trim() || seenAi.has(val)) continue;
    seenAi.add(val);
    nextAi.push(val);
  }
  const next: TabFilledValues = { memory: nextMem, ai: nextAi };
  try {
    await chrome.storage.session.set({ [filledValuesSessionKey(tabId)]: next });
  } catch {
    // ignore in environments without storage.session
  }
  return next;
}

export async function clearTabFilledValues(tabId: number): Promise<void> {
  try {
    await chrome.storage.session.remove(filledValuesSessionKey(tabId));
  } catch {
    // ignore
  }
}
