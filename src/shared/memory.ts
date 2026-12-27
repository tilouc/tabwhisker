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
import { isConsented } from './consent';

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
  /** true when the same section title contains an explicit first-name or full-name field for `self`. */
  hasSiblingFirstOrFullNameInSection?: boolean;
  /** true when the same fieldset/group title contains an explicit first-name or full-name field for `self`. */
  hasSiblingFirstOrFullNameInGroup?: boolean;
  /** true when the same form/section contains a payment card field (disables cat, grey text, fill, and bubble). */
  hasCardFieldInForm?: boolean;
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
  hasCardFieldInForm?: boolean;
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

function isValidIban(rawCandidate: string): boolean {
  const cleaned = rawCandidate.replace(/[\s-]+/g, '').toUpperCase();
  if (cleaned.length < 15 || cleaned.length > 34) return false;
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(cleaned)) return false;
  const rearranged = cleaned.slice(4) + cleaned.slice(0, 4);
  let digits = '';
  for (let i = 0; i < rearranged.length; i += 1) {
    const code = rearranged.charCodeAt(i);
    if (code >= 65 && code <= 90) digits += String(code - 55);
    else digits += rearranged[i]!;
  }
  try {
    return BigInt(digits) % 97n === 1n;
  } catch {
    return false;
  }
}

function ribAccountToDigits(account: string): string {
  let out = '';
  for (const ch of account.toUpperCase()) {
    const code = ch.charCodeAt(0);
    if (code >= 48 && code <= 57) out += ch;
    else if (code >= 65 && code <= 73) out += String(code - 64); // A..I -> 1..9
    else if (code >= 74 && code <= 82) out += String(code - 73); // J..R -> 1..9
    else if (code >= 83 && code <= 90) out += String(code - 81); // S..Z -> 2..9
    else return '';
  }
  return out;
}

function isValidFrenchRib(bank: string, branch: string, account: string, key: string): boolean {
  if (!/^\d{5}$/.test(bank) || !/^\d{5}$/.test(branch) || !/^\d{2}$/.test(key)) return false;
  const accDigits = ribAccountToDigits(account);
  if (accDigits.length !== 11) return false;
  const b = BigInt(bank);
  const g = BigInt(branch);
  const c = BigInt(accDigits);
  if (b === 0n && g === 0n && c === 0n) return false;
  const expected = 97n - ((89n * b + 15n * g + 3n * c) % 97n);
  return BigInt(key) === expected;
}

function isValidFrenchNir(
  sex: string,
  year: string,
  month: string,
  dept: string,
  commune: string,
  order: string,
  key: string,
): boolean {
  const deptNorm = dept.toUpperCase().replace('2A', '19').replace('2B', '18');
  if (!/^\d{2}$/.test(deptNorm)) return false;
  const base13 = `${sex}${year}${month}${deptNorm}${commune}${order}`;
  if (!/^\d{13}$/.test(base13) || !/^\d{2}$/.test(key)) return false;
  const keyNum = BigInt(key);
  if (keyNum < 1n || keyNum > 97n) return false;
  const expected = 97n - (BigInt(base13) % 97n);
  return keyNum === expected;
}

const IBAN_CANDIDATE_RE = /\b[A-Z]{2}\d{2}(?:[\s-]?[A-Z0-9]){11,30}\b/gi;
const RIB_CANDIDATE_RE = /\b(\d{5})[\s-]?(\d{5})[\s-]?([A-Z0-9]{11})[\s-]?(\d{2})\b/gi;
const NIR_CANDIDATE_RE =
  /\b([12])[\s.-]?(\d{2})[\s.-]?(0[1-9]|1[0-2]|20|62|63)[\s.-]?(\d{2}|2[AB])[\s.-]?(\d{3})[\s.-]?(\d{3})[\s.-]?(\d{2})\b/gi;
const US_SSN_RE = /\b(?!000|666|9\d{2})\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/;
const CARD_DIGITS_RE = /(?<![+\dA-Za-z])\d(?:[\s-]?\d){12,18}\b/g;

/** detects payment cards (Luhn), IBAN (mod 97), French RIB, French NIR, US SSN, API keys, Bearer tokens, and JWTs even inside longer text. */
export function looksLikeSensitiveValue(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (SECRET_VALUE_RE.test(trimmed)) return true;
  if (US_SSN_RE.test(trimmed)) return true;

  for (const match of trimmed.matchAll(IBAN_CANDIDATE_RE)) {
    // Strip trailing prose words (e.g. "DE89 3704 ... 00 ok") without truncating numeric IBAN groups.
    const parts = match[0].trim().split(/[\s-]+/);
    while (parts.length > 1 && /^[A-Za-z]+$/.test(parts[parts.length - 1]!)) {
      parts.pop();
    }
    if (isValidIban(parts.join(''))) return true;
  }
  for (const match of trimmed.matchAll(RIB_CANDIDATE_RE)) {
    if (isValidFrenchRib(match[1]!, match[2]!, match[3]!, match[4]!)) return true;
  }
  for (const match of trimmed.matchAll(NIR_CANDIDATE_RE)) {
    if (isValidFrenchNir(match[1]!, match[2]!, match[3]!, match[4]!, match[5]!, match[6]!, match[7]!)) {
      return true;
    }
  }
  for (const match of trimmed.matchAll(CARD_DIGITS_RE)) {
    const digits = match[0].replace(/[\s-]/g, '');
    if (digits.length >= 13 && digits.length <= 19 && !digits.startsWith('0') && passesLuhn(digits)) {
      return true;
    }
  }
  return false;
}

/** single shared sensitivity check across cat, remember bubble, fill, and storage save. */
export function isSensitiveForMemory(field: {
  kind?: SnapshotField['kind'];
  inputType?: string;
  autocomplete?: string;
  label?: string;
  name?: string;
  id?: string;
  placeholder?: string;
  section?: string;
  group?: string;
}): boolean {
  return isSensitiveField({
    tagName: field.kind === 'textarea' ? 'textarea' : 'input',
    inputType: field.inputType,
    autocomplete: field.autocomplete,
    label: field.label,
    name: field.name,
    id: field.id,
    placeholder: field.placeholder,
    section: field.section,
    group: field.group,
  });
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
    .replace(/[*•:?!,;.'’‘"“”()[\]{}/\\|_+&-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
}

const PERSON_PATTERNS: readonly { scope: Exclude<PersonScope, 'self'>; re: RegExp }[] = [
  {
    scope: 'emergency',
    re: /\b(?:emergency(?:\s+contact)?|contact\s+d\s+urgence|personne\s+a\s+contacter|personne\s+a\s+prevenir|a\s+prevenir|person\s+to\s+notify|next\s+of\s+kin|en\s+cas\s+d\s+urgence|en\s+cas\s+de\s+probleme|d\s+urgence|urgence)\b/,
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
    re: /\b(?:spouse|partner|business\s+partner|associe(?:e)?|conjoint(?:e)?|epou(?:x|se)|roommate|colocataire|employer|employeur|ancien\s+employeur|manager|supervisor|superviseur|responsable\s+direct|medecin|doctor|mairie|prefecture|autre\s+personne|other\s+person)\b/,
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
  'prenom nom': 'name',
  'first and last name': 'name',
  'first last name': 'name',
  'nom et prenom': 'name_last_first',
  'nom prenom': 'name_last_first',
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
  'ville de residence': 'city',
  'ville commune': 'city',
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
  'current school': 'school',
  university: 'school',
  ecole: 'school',
  'ecole actuelle': 'school',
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

const ORG_SECTION_WORDS_RE =
  /\b(?:entreprise|company|societe|ecole|school|universite|university|organization|organisation)\b/g;

const SECTION_ALWAYS_BLOCK_RE =
  /\b(?:lieu\s+de\s+naissance|place\s+of\s+birth|facturation|billing|livraison|shipping|etablissement)\b/;

function isDisqualifiedByContext(
  slot: string,
  label: string | undefined,
  section: string | undefined,
  group: string | undefined,
  allowOrgInSection = false,
  allowOrgInGroup = false,
  skipLabelDisq = false,
): boolean {
  const baseSlot = slot === 'name_last_first' ? 'name' : slot;
  const disq = COMPOUND_DISQUALIFIERS[baseSlot];
  if (!disq) return false;
  if (!skipLabelDisq) {
    const normLabel = normalizeQuestion(label);
    if (normLabel && disq.test(normLabel)) return true;
  }
  const normSection = normalizeQuestion(section);
  if (normSection) {
    if (SECTION_ALWAYS_BLOCK_RE.test(normSection)) return true;
    const cleaned = allowOrgInSection ? normSection.replace(ORG_SECTION_WORDS_RE, ' ') : normSection;
    if (disq.test(cleaned)) return true;
  }
  const normGroup = normalizeQuestion(group);
  if (normGroup) {
    if (SECTION_ALWAYS_BLOCK_RE.test(normGroup)) return true;
    const cleaned = allowOrgInGroup ? normGroup.replace(ORG_SECTION_WORDS_RE, ' ') : normGroup;
    if (disq.test(cleaned)) return true;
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
  > & { name?: string; id?: string; placeholder?: string },
  memory: MemoryStore,
  context: MemoryMatchContext,
): MemoryMatch | null {
  if (!context.allowMemory) return null;
  if (context.hasCardFieldInForm) return null;
  if (!isMemoryEligibleField(field)) return null;
  if ((field.value ?? '').trim().length > 0) return null;
  if (isSensitiveForMemory(field)) {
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
  // Organization words in a heading/section do not block `self` fields when that same
  // heading/group contains an explicit first-name or full-name field.
  if (effectiveSlot) {
    const checkSlot = effectiveSlot === 'name_last_first' ? 'name' : effectiveSlot;
    const allowOrgInSection =
      personScope === 'self' && context.hasSiblingFirstOrFullNameInSection === true;
    const allowOrgInGroup =
      personScope === 'self' && context.hasSiblingFirstOrFullNameInGroup === true;
    const isExactLabelSynonym = Boolean(
      candidateLabel &&
        effectiveSlot === labelSlot &&
        Object.prototype.hasOwnProperty.call(SYNONYM_SLOTS, candidateLabel),
    );
    if (
      isDisqualifiedByContext(
        checkSlot,
        field.label,
        field.section,
        field.group,
        allowOrgInSection,
        allowOrgInGroup,
        isExactLabelSynonym,
      )
    ) {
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

function isExplicitFirstOrFullNameField(
  field: Pick<SnapshotField, 'kind' | 'inputType' | 'autocomplete' | 'label' | 'section' | 'group'>,
): boolean {
  if (detectPersonScope(field.label) !== 'self') return false;
  const acSlot = resolveAutocompleteSlot(field.autocomplete);
  if (acSlot === 'first_name' || acSlot === 'name') return true;
  const normLabel = normalizeQuestion(field.label);
  if (!normLabel || isAmbiguousBareName(normLabel)) return false;
  const slot = resolveSlot(normLabel);
  if (slot !== 'first_name' && slot !== 'name' && slot !== 'name_last_first') return false;
  const checkSlot = slot === 'name_last_first' ? 'name' : slot;
  const disq = COMPOUND_DISQUALIFIERS[checkSlot];
  return !disq || !disq.test(normLabel);
}

const STRONG_CARD_FIELD_RE =
  /\b(?:cvv2?|cvc|ccv|csc|cryptogramme|credit\s*card|debit\s*card|carte\s+bancaire|carte\s+de\s+credit|carte\s+de\s+paiement|carte\s+bleue|iban)\b/;

const WEAK_CARD_FIELD_RE =
  /\b(?:card\s*number|cardholder|card\s*holder|name\s+on\s+card|numero\s+de\s+carte|n\s*de\s+carte|num\s*carte)\b/;

const NON_PAYMENT_CARD_WORDS_RE =
  /\b(?:identite|identity|vitale|etudiant|student|sejour|bus|transport|fidelite|loyalty|bibliotheque|library)\b/;

/** detects payment card fields. sure signs (cc-*, cvv/cvc/csc, credit/debit card, carte bancaire/bleue/credit, iban) are never cancelled by student/loyalty/identity words. */
export function isCardLikeField(field: {
  autocomplete?: string;
  label?: string;
  name?: string;
  id?: string;
  placeholder?: string;
}): boolean {
  const ac = (field.autocomplete ?? '').toLowerCase();
  if (/\bcc-(?:number|name|given-name|additional-name|family-name|exp|exp-month|exp-year|csc|type)\b/.test(ac)) {
    return true;
  }
  const norm = normalizeQuestion(
    [field.label, field.name, field.id, field.placeholder]
      .filter(Boolean)
      .join(' ')
      .replace(/([a-z])([A-Z])/g, '$1 $2'),
  );
  if (!norm) return false;
  if (STRONG_CARD_FIELD_RE.test(norm)) return true;
  if (NON_PAYMENT_CARD_WORDS_RE.test(norm)) return false;
  return WEAK_CARD_FIELD_RE.test(norm);
}

export type FormFieldSummary = Pick<
  SnapshotField,
  'kind' | 'inputType' | 'autocomplete' | 'label' | 'section' | 'group'
> & { name?: string; id?: string; placeholder?: string };

/**
 * Single shared form-context computation used by BOTH the `fill` button
 * (`buildMemoryPlan`) and the single-field cat (`extractSingleFieldForMemory`)
 * so they always agree on every field — including a first-name field proving
 * its own section is about a person.
 */
export function computeFormMatchContext(
  target: FormFieldSummary,
  formFields: readonly FormFieldSummary[],
): Pick<
  MemoryMatchContext,
  | 'hasSiblingFirstName'
  | 'hasSiblingFirstOrFullNameInSection'
  | 'hasSiblingFirstOrFullNameInGroup'
  | 'hasCardFieldInForm'
> {
  const targetScope = detectPersonScope(target.label, target.section, target.group);
  const targetSection = normalizeQuestion(target.section);
  const targetGroup = normalizeQuestion(target.group);

  let hasSiblingFirstName = false;
  let hasSiblingFirstOrFullNameInSection = false;
  let hasSiblingFirstOrFullNameInGroup = false;
  let hasCardFieldInForm = false;

  for (const field of formFields) {
    if (isCardLikeField(field)) {
      hasCardFieldInForm = true;
    }
    if (!isMemoryEligibleField(field)) continue;
    if (isFirstNameField(field)) {
      const fScope = detectPersonScope(field.label, field.section, field.group);
      if (fScope === targetScope) hasSiblingFirstName = true;
    }
    if (isExplicitFirstOrFullNameField(field)) {
      if (targetSection && normalizeQuestion(field.section) === targetSection) {
        hasSiblingFirstOrFullNameInSection = true;
      }
      if (targetGroup && normalizeQuestion(field.group) === targetGroup) {
        hasSiblingFirstOrFullNameInGroup = true;
      }
    }
  }

  return {
    hasSiblingFirstName,
    hasSiblingFirstOrFullNameInSection,
    hasSiblingFirstOrFullNameInGroup,
    hasCardFieldInForm,
  };
}

const PERSON_ANCHOR_SLOTS = new Set([
  'first_name',
  'last_name',
  'name',
  'name_last_first',
  'phone',
  'address',
  'city',
]);

/**
 * True when a form/section contains a known person field (first name, last name,
 * full name, phone, address, or city). An email alone is NOT enough.
 * An explicit `self` first-name or full-name field always counts, regardless of
 * organization words in the page/section title (e.g. "rejoins notre entreprise").
 */
export function hasKnownPersonField(fields: readonly FormFieldSummary[]): boolean {
  for (const field of fields) {
    if (!isMemoryEligibleField(field)) continue;
    if (isCardLikeField(field)) continue;
    if (isExplicitFirstOrFullNameField(field)) return true;
    const acSlot = resolveAutocompleteSlot(field.autocomplete);
    if (acSlot && PERSON_ANCHOR_SLOTS.has(acSlot)) return true;
    const scope = detectPersonScope(field.label, field.section, field.group);
    const norm = normalizeQuestion(field.label);
    const candidate = scope === 'self' ? norm : stripPersonPhrases(norm);
    const slot = resolveSlot(candidate);
    if (slot && PERSON_ANCHOR_SLOTS.has(slot)) {
      const checkSlot = slot === 'name_last_first' ? 'name' : slot;
      const isExact = Object.prototype.hasOwnProperty.call(SYNONYM_SLOTS, candidate);
      if (!isDisqualifiedByContext(checkSlot, field.label, field.section, field.group, false, false, isExact)) {
        return true;
      }
    }
  }
  return false;
}

const APPLICATION_TITLE_ALLOW_RE =
  /\b(?:candidature|candidater|postuler|admissions?|job\s+application|internship\s+application|student\s+application|application\s+form|apply\s+for|apply\s+to|demande\s+de\s+stage|dossier\s+d\s+inscription)\b/;

const APPLICATION_TITLE_BLOCK_RE =
  /\b(?:newsletter|infolettre|login|log\s+in|connexion|se\s+connecter|sign\s+in|signin|search|rechercher|recherche|chercher|payment|paiement|checkout)\b/;

/** true when a title/heading names newsletter, login, search, or payment. */
export function isBlockedApplicationTitle(rawTitle: string | undefined): boolean {
  const norm = normalizeQuestion(rawTitle);
  if (!norm) return false;
  return APPLICATION_TITLE_BLOCK_RE.test(norm);
}

/**
 * whole-word check for application / multi-step form titles.
 * if ANY supplied title (page or heading) says newsletter, login, search, or
 * payment, the answer is false even if another title says yes.
 */
export function isApplicationTitle(...rawTitles: (string | undefined)[]): boolean {
  let matched = false;
  for (const rawTitle of rawTitles) {
    const norm = normalizeQuestion(rawTitle);
    if (!norm) continue;
    if (APPLICATION_TITLE_BLOCK_RE.test(norm)) return false;
    if (APPLICATION_TITLE_ALLOW_RE.test(norm)) matched = true;
  }
  return matched;
}

const REMEMBER_EXCLUDED_RE =
  /\b(?:search|rechercher|recherche|chercher|query|comment|commentaire|write\s+a\s+comment|leave\s+a\s+comment|message|your\s+message|votre\s+message|ecrire\s+un\s+message|promo|promo\s+code|code\s+promo|coupon|voucher|discount|reduction|gift\s+code|gift\s+card|code\s+cadeau|carte\s+cadeau|bon\s+d\s+achat|username|user\s+name|nom\s+d\s+utilisateur|identifiant|login|pseudo|captcha|recaptcha|hcaptcha|turnstile|quantity|qty|quantite|qte)\b/;

/** excludes noisy non-reusable fields from the remember bubble even inside an application form. */
export function isExcludedFromRememberBubble(field: {
  inputType?: string;
  label?: string;
  name?: string;
  id?: string;
  placeholder?: string;
}): boolean {
  if ((field.inputType ?? '').toLowerCase() === 'search') return true;
  const norm = normalizeQuestion(
    [field.label, field.name, field.id, field.placeholder].filter(Boolean).join(' '),
  );
  if (!norm) return false;
  return REMEMBER_EXCLUDED_RE.test(norm);
}

/** builds a local memory autofill plan; allows partial matches and counts unknown eligible fields. */
export function buildMemoryPlan(
  snapshot: DomSnapshot,
  memory: MemoryStore,
  context: MemoryMatchContext,
): MemoryPlanResult {
  if (
    context.hasCardFieldInForm ||
    snapshot.hasCardFieldInForm ||
    snapshot.fields.some((f) => isCardLikeField(f))
  ) {
    return {
      plan: null,
      matches: [],
      readyCount: 0,
      unknownCount: 0,
      unknownFieldIndices: [],
      hasCardFieldInForm: true,
    };
  }
  if (!context.allowMemory || !snapshot.fields.length) {
    return { plan: null, matches: [], readyCount: 0, unknownCount: 0, unknownFieldIndices: [] };
  }
  const actions: AutofillAction[] = [];
  const matches: MemoryMatch[] = [];
  const unknownFieldIndices: number[] = [];

  for (const field of snapshot.fields) {
    if (!isMemoryEligibleField(field)) continue;
    if ((field.value ?? '').trim().length > 0) continue;
    if (isSensitiveForMemory(field)) {
      continue;
    }

    const formCtx = computeFormMatchContext(field, snapshot.fields);
    const match = matchFieldFromMemory(field, memory, {
      ...context,
      ...formCtx,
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

function buildFlexibleEncodedRegex(value: string): RegExp | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  let pattern = '';
  let inSpace = false;
  for (const ch of Array.from(trimmed)) {
    if (/\s/.test(ch)) {
      if (!inSpace) {
        pattern += '(?:\\s|%20|\\+)+';
        inSpace = true;
      }
      continue;
    }
    inSpace = false;
    let enc = ch;
    try {
      enc = encodeURIComponent(ch);
    } catch {
      enc = ch;
    }
    if (enc !== ch) {
      pattern += `(?:${escapeRegExp(ch)}|${escapeRegExp(enc)})`;
    } else {
      pattern += escapeRegExp(ch);
    }
  }
  return pattern ? new RegExp(pattern, 'gi') : null;
}

function buildPhoneRegex(value: string): RegExp | null {
  const digits = value.replace(/\D/g, '');
  if (digits.length < 7) return null;
  let core = digits;
  let isFrench = false;
  if (digits.startsWith('0033') && digits.length === 13) {
    core = digits.slice(4);
    isFrench = true;
  } else if (digits.startsWith('33') && digits.length === 11) {
    core = digits.slice(2);
    isFrench = true;
  } else if (digits.startsWith('0') && digits.length === 10) {
    core = digits.slice(1);
    isFrench = true;
  }
  const sep = '(?:[\\s.()-]|%20|%2[Dd]|\\+)*';
  if (isFrench && core.length === 9) {
    const tail = core.split('').map(escapeRegExp).join(sep);
    return new RegExp(`(?:(?:\\+|%2[Bb]|00)33${sep}(?:\\(0\\)${sep})?|0${sep})${tail}`, 'gi');
  }
  const pattern = digits.split('').map(escapeRegExp).join(sep);
  return new RegExp(`(?:\\+|%2[Bb])?${pattern}`, 'gi');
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
  const encodedRe = buildFlexibleEncodedRegex(value);
  if (encodedRe) out = out.replace(encodedRe, '[redacted]');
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
 * Single shared redactor for ANY text coming from a web page (pageText, url, title,
 * @tab title/url/text, snappedText). Removes saved emails, phones in every format,
 * addresses, long answers (> 100 chars), and non-context filled values.
 */
export function redactTextForAi(
  text: string,
  memory: MemoryStore,
  filled: TabFilledValues,
): string {
  if (!text) return text;
  let out = text;
  for (const entry of Object.values(memory.entries)) {
    for (const ans of entry.answers) {
      const cat = slotCategoryForKey(entry.questionKey, ans.value);
      if (cat === 'email' || cat === 'phone' || cat === 'address' || cat === 'long') {
        out = redactTextValue(out, ans.value, cat);
      }
    }
  }
  for (const rec of filled.memory) {
    if (!CONTEXT_SAFE_CATEGORIES.has(rec.category)) {
      out = redactTextValue(out, rec.value, rec.category);
    }
  }
  return out;
}

/**
 * Strips memory-filled values from outgoing AI field values, and redacts ONLY
 * emails, phone numbers, addresses, long answers (> 100 chars), and non-context
 * filled values from page text, url, and title — keeping cities, countries, first
 * names, and job titles (e.g. "lille") intact. Never alters user-typed chat text.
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

  const pageText = snapshot.pageText
    ? redactTextForAi(snapshot.pageText, memory, filled)
    : undefined;
  const url = redactTextForAi(snapshot.url, memory, filled);
  const title = redactTextForAi(snapshot.title, memory, filled);

  return {
    ...snapshot,
    url,
    title,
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
    const formCtx = computeFormMatchContext(field, snapshot.fields);
    return matchFieldFromMemory(probe, memory, { ...context, ...formCtx }) === null;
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
      const slotPart = key.includes(':') ? key.split(':').slice(1).join(':') : key;
      const labelForCheck =
        typeof e.displayLabel === 'string' && e.displayLabel.trim()
          ? e.displayLabel.trim()
          : slotPart;
      if (
        isSensitiveForMemory({ label: labelForCheck, section: personScope }) ||
        isSensitiveForMemory({ label: slotPart, section: personScope })
      ) {
        continue;
      }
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
      const existingRawMemory = stored[MEMORY_KEY];
      const existingMemory = coerceMemoryStore(existingRawMemory);
      const rawHadEntries =
        existingRawMemory !== undefined &&
        JSON.stringify(existingRawMemory) !== JSON.stringify(existingMemory);
      const rawSettings = stored.settings as Record<string, unknown> | undefined;
      if (!rawSettings || typeof rawSettings !== 'object') {
        if (rawHadEntries) {
          await chrome.storage.local.set({ [MEMORY_KEY]: existingMemory });
        }
        return;
      }
      const legacyProfile = typeof rawSettings.autofillProfile === 'string'
        ? rawSettings.autofillProfile
        : '';
      const hasLegacySiteFlag = 'siteCacheEnabled' in rawSettings;
      if (!legacyProfile.trim() && !('autofillProfile' in rawSettings) && !hasLegacySiteFlag) {
        if (rawHadEntries) {
          await chrome.storage.local.set({ [MEMORY_KEY]: existingMemory });
        }
        return;
      }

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
    if (!(await isConsented())) return emptyTabFilledValues();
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

export function mergeTabFilledValues(
  base: TabFilledValues,
  patch: { memory?: FilledValueRecord[]; ai?: string[] },
): TabFilledValues {
  const seenMem = new Set(base.memory.map((r) => `${r.category}:${r.value}`));
  const nextMem = [...base.memory];
  for (const rec of patch.memory ?? []) {
    const sig = `${rec.category}:${rec.value}`;
    if (!rec.value.trim() || seenMem.has(sig)) continue;
    seenMem.add(sig);
    nextMem.push(rec);
  }
  const seenAi = new Set(base.ai);
  const nextAi = [...base.ai];
  for (const val of patch.ai ?? []) {
    if (!val.trim() || seenAi.has(val)) continue;
    seenAi.add(val);
    nextAi.push(val);
  }
  return { memory: nextMem, ai: nextAi };
}

// --- Stage 2: Remember-bubble candidates, pending session storage & cat outline luminance ---

export interface PendingRememberCandidate {
  questionKey: string;
  displayLabel: string;
  personScope: PersonScope;
  value: string;
  checked: boolean;
  isConflict: boolean;
  mode: 'add' | 'replace';
  existingValue?: string;
  sourceDomain?: string;
}

export interface PendingRememberState {
  topDomain: string;
  items: PendingRememberCandidate[];
  submitted: boolean;
  shownAfterSubmit: boolean;
  /** set when navigation starts before submit arrives, so loading->submit order never drops waiting answers. */
  loadingAt?: number;
  /** set when navigation completes before submit arrives, waiting briefly for an in-flight submit message. */
  completedAt?: number;
  updatedAt: number;
}

export interface RememberFieldInput {
  kind: SnapshotField['kind'];
  inputType?: string;
  autocomplete?: string;
  label?: string;
  name?: string;
  id?: string;
  placeholder?: string;
  section?: string;
  group?: string;
  value: string;
  /** value originally placed by the cat or by AI (skipped if unchanged; proposed if edited). */
  initialAutoFilledValue?: string;
}

export interface RememberContext {
  topLevelDomain?: string | null;
  allowMemory: boolean;
  allowRemember: boolean;
  /** true when the form/section contains a known person field (first name, last name, full name, phone, address, city). */
  hasPersonFieldInForm?: boolean;
  /** true when the form/section contains a payment card field. */
  hasCardFieldInForm?: boolean;
  /** page/form titles checked as whole words for multi-step application forms. */
  pageTitle?: string;
  formTitle?: string;
  hasApplicationTitle?: boolean;
}

export function pendingRememberSessionKey(tabId: number): string {
  return `pending-remember:${tabId}`;
}

export function buildRememberCandidates(
  fields: RememberFieldInput[],
  memory: MemoryStore,
  context: RememberContext,
): PendingRememberCandidate[] {
  if (!context.allowMemory || !context.allowRemember || context.hasCardFieldInForm || fields.length === 0) {
    return [];
  }
  if (fields.some((f) => isCardLikeField(f))) return [];
  const hasPerson =
    context.hasPersonFieldInForm !== undefined
      ? context.hasPersonFieldInForm
      : hasKnownPersonField(fields.map((f) => ({ ...f, label: f.label ?? '' })));
  const pageBlocked =
    isBlockedApplicationTitle(context.pageTitle) ||
    isBlockedApplicationTitle(context.formTitle);
  const baseAppTitle =
    !pageBlocked &&
    (context.hasApplicationTitle === true ||
      isApplicationTitle(context.pageTitle, context.formTitle));
  const anyFieldAppTitle =
    !pageBlocked &&
    fields.some((f) => isApplicationTitle(context.pageTitle, context.formTitle, f.section, f.group));
  if (!hasPerson && !baseAppTitle && !anyFieldAppTitle) return [];
  const domain =
    topLevelDomain(context.topLevelDomain ?? undefined) ??
    (context.topLevelDomain ? context.topLevelDomain.trim().toLowerCase().replace(/^www\./, '') : null);
  if (domain && memory.ignoredSites.includes(domain)) return [];

  const firstNameScopes = new Set<PersonScope>();
  for (const field of fields) {
    if (!isMemoryEligibleField(field)) continue;
    if (isFirstNameField({ ...field, label: field.label ?? '' })) {
      firstNameScopes.add(detectPersonScope(field.label, field.section, field.group));
    }
  }

  const byKey = new Map<string, PendingRememberCandidate>();
  for (const field of fields) {
    if (!isMemoryEligibleField(field)) continue;
    if (!hasPerson) {
      const fieldBlocked =
        pageBlocked ||
        isBlockedApplicationTitle(field.section) ||
        isBlockedApplicationTitle(field.group);
      const fieldHasApp =
        !fieldBlocked &&
        (baseAppTitle || isApplicationTitle(context.pageTitle, context.formTitle, field.section, field.group));
      if (!fieldHasApp) continue;
    }
    if (isExcludedFromRememberBubble(field)) continue;
    const val = (field.value ?? '').trim().slice(0, MAX_MEMORY_VALUE_LEN);
    if (val.length < 2) continue;
    if (field.initialAutoFilledValue !== undefined && val === field.initialAutoFilledValue.trim()) {
      continue;
    }
    if (isSensitiveForMemory(field)) {
      continue;
    }
    if (looksLikeSensitiveValue(val)) continue;

    const rawLabel = (field.label ?? '').trim();
    const personScope = detectPersonScope(rawLabel, field.section, field.group);
    const normLabel = normalizeQuestion(rawLabel);
    const candidateLabel = personScope === 'self' ? normLabel : stripPersonPhrases(normLabel);
    const labelSlot = candidateLabel ? resolveSlot(candidateLabel) : null;
    const acSlot = resolveAutocompleteSlot(field.autocomplete);

    let questionKey: string | null = null;
    if (isAmbiguousBareName(candidateLabel)) {
      if (acSlot === 'last_name' || acSlot === 'first_name' || acSlot === 'name') {
        questionKey = `${personScope}:${acSlot}`;
      } else if (firstNameScopes.has(personScope)) {
        questionKey = `${personScope}:last_name`;
      } else {
        questionKey = `${personScope}:name`;
      }
    } else if (labelSlot && labelSlot !== 'name_last_first') {
      const disq = COMPOUND_DISQUALIFIERS[labelSlot];
      const isExact = Object.prototype.hasOwnProperty.call(SYNONYM_SLOTS, candidateLabel);
      if (isExact || !disq || !disq.test(candidateLabel)) {
        questionKey = `${personScope}:${labelSlot}`;
      }
    } else if (!labelSlot && acSlot && !isDisqualifiedForAutocomplete(normLabel, acSlot)) {
      questionKey = `${personScope}:${acSlot}`;
    }

    if (!questionKey) {
      questionKey = questionKeyForLabel(rawLabel, personScope);
    }
    if (!questionKey || !isSafeRecordKey(questionKey)) continue;

    const existing = Object.prototype.hasOwnProperty.call(memory.entries, questionKey)
      ? memory.entries[questionKey]
      : undefined;
    if (existing?.answers.some((a) => a.value.trim().toLowerCase() === val.toLowerCase())) {
      continue;
    }

    const displayLabel = rawLabel.toLowerCase() || questionKey.split(':').slice(1).join(':');
    const candidate: PendingRememberCandidate = {
      questionKey,
      displayLabel,
      personScope,
      value: val,
      checked: personScope === 'self',
      isConflict: Boolean(existing && existing.answers.length > 0),
      mode: 'add',
      ...(existing?.answers[0]?.value ? { existingValue: existing.answers[0].value } : {}),
      ...(domain ? { sourceDomain: domain } : {}),
    };
    byKey.set(questionKey, candidate);
  }
  return [...byKey.values()];
}

export function mergePendingRemember(
  existing: PendingRememberState | null,
  incoming: PendingRememberCandidate[],
  topDomain: string,
  now = Date.now(),
): PendingRememberState {
  const normDomain = topLevelDomain(topDomain) ?? topDomain.trim().toLowerCase().replace(/^www\./, '');
  const baseItems = existing && existing.topDomain === normDomain ? existing.items : [];
  const byKey = new Map<string, PendingRememberCandidate>();
  for (const item of baseItems) byKey.set(item.questionKey, item);
  for (const item of incoming) byKey.set(item.questionKey, item);
  return {
    topDomain: normDomain,
    items: [...byKey.values()],
    submitted: existing && existing.topDomain === normDomain ? existing.submitted : false,
    shownAfterSubmit: existing && existing.topDomain === normDomain ? existing.shownAfterSubmit : false,
    updatedAt: now,
  };
}

export function coercePendingRemember(raw: unknown): PendingRememberState | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const input = raw as Partial<PendingRememberState>;
  if (typeof input.topDomain !== 'string' || !Array.isArray(input.items)) return null;
  const items: PendingRememberCandidate[] = [];
  for (const rawItem of input.items) {
    if (!rawItem || typeof rawItem !== 'object') continue;
    const item = rawItem as Partial<PendingRememberCandidate>;
    if (typeof item.questionKey !== 'string' || !isSafeRecordKey(item.questionKey)) continue;
    if (typeof item.value !== 'string') continue;
    const val = item.value.trim().slice(0, MAX_MEMORY_VALUE_LEN);
    if (val.length < 2 || looksLikeSensitiveValue(val)) continue;
    const personScope: PersonScope =
      typeof item.personScope === 'string' && (PERSON_SCOPES as readonly string[]).includes(item.personScope)
        ? (item.personScope as PersonScope)
        : 'self';
    items.push({
      questionKey: item.questionKey,
      displayLabel:
        typeof item.displayLabel === 'string' && item.displayLabel.trim()
          ? item.displayLabel.trim().slice(0, 120)
          : item.questionKey,
      personScope,
      value: val,
      checked: typeof item.checked === 'boolean' ? item.checked : personScope === 'self',
      isConflict: item.isConflict === true,
      mode: item.mode === 'replace' ? 'replace' : 'add',
      ...(typeof item.existingValue === 'string' ? { existingValue: item.existingValue } : {}),
      ...(typeof item.sourceDomain === 'string' ? { sourceDomain: item.sourceDomain } : {}),
    });
  }
  if (items.length === 0) return null;
  return {
    topDomain: input.topDomain.toLowerCase().replace(/^www\./, ''),
    items,
    submitted: input.submitted === true,
    shownAfterSubmit: input.shownAfterSubmit === true,
    ...(typeof input.loadingAt === 'number' && Number.isFinite(input.loadingAt)
      ? { loadingAt: input.loadingAt }
      : {}),
    ...(typeof input.completedAt === 'number' && Number.isFinite(input.completedAt)
      ? { completedAt: input.completedAt }
      : {}),
    updatedAt: typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt) ? input.updatedAt : 0,
  };
}

export type PendingRememberEvent = 'loading' | 'submit' | 'complete' | 'grace-expired';

export interface PendingRememberTransition {
  nextState: PendingRememberState | null;
  action: 'none' | 'show-bubble' | 'wait-grace' | 'clear';
}

/**
 * Pure state machine handling all races between `submit` and `tabs.onUpdated`
 * (`submit -> loading -> complete`, `loading -> submit -> complete`,
 * `loading -> complete -> submit`), while still clearing on a simple reload.
 */
export function transitionPendingRemember(
  state: PendingRememberState | null,
  event: PendingRememberEvent,
  now = Date.now(),
): PendingRememberTransition {
  if (!state) return { nextState: null, action: 'none' };
  switch (event) {
    case 'submit': {
      const next: PendingRememberState = {
        topDomain: state.topDomain,
        items: state.items,
        submitted: true,
        shownAfterSubmit: false,
        updatedAt: now,
      };
      if (state.completedAt !== undefined && !state.shownAfterSubmit) {
        return {
          nextState: { ...next, shownAfterSubmit: true },
          action: 'show-bubble',
        };
      }
      if (state.loadingAt !== undefined) next.loadingAt = state.loadingAt;
      return { nextState: next, action: 'none' };
    }
    case 'loading': {
      if (state.shownAfterSubmit) {
        return { nextState: null, action: 'clear' };
      }
      const next: PendingRememberState = {
        topDomain: state.topDomain,
        items: state.items,
        submitted: state.submitted,
        shownAfterSubmit: false,
        loadingAt: now,
        updatedAt: now,
      };
      return { nextState: next, action: 'none' };
    }
    case 'complete': {
      if (state.shownAfterSubmit) {
        return { nextState: null, action: 'clear' };
      }
      if (state.submitted) {
        return {
          nextState: {
            topDomain: state.topDomain,
            items: state.items,
            submitted: true,
            shownAfterSubmit: true,
            updatedAt: now,
          },
          action: 'show-bubble',
        };
      }
      return {
        nextState: {
          topDomain: state.topDomain,
          items: state.items,
          submitted: false,
          shownAfterSubmit: false,
          ...(state.loadingAt !== undefined ? { loadingAt: state.loadingAt } : {}),
          completedAt: now,
          updatedAt: now,
        },
        action: 'wait-grace',
      };
    }
    case 'grace-expired': {
      if (state.submitted && !state.shownAfterSubmit) {
        return {
          nextState: {
            topDomain: state.topDomain,
            items: state.items,
            submitted: true,
            shownAfterSubmit: true,
            updatedAt: now,
          },
          action: 'show-bubble',
        };
      }
      if (!state.submitted) {
        return { nextState: null, action: 'clear' };
      }
      return { nextState: state, action: 'none' };
    }
  }
}

export async function loadPendingRemember(tabId: number): Promise<PendingRememberState | null> {
  try {
    const key = pendingRememberSessionKey(tabId);
    const stored = await chrome.storage.session.get(key);
    return coercePendingRemember(stored[key]);
  } catch {
    return null;
  }
}

export async function savePendingRemember(tabId: number, state: PendingRememberState): Promise<void> {
  try {
    const clean = coercePendingRemember(state);
    const key = pendingRememberSessionKey(tabId);
    if (!clean) {
      await chrome.storage.session.remove(key);
      return;
    }
    if (!(await isConsented())) return;
    await chrome.storage.session.set({ [key]: clean });
  } catch {
    // ignore
  }
}

export async function clearPendingRemember(tabId: number): Promise<void> {
  try {
    await chrome.storage.session.remove(pendingRememberSessionKey(tabId));
  } catch {
    // ignore
  }
}

export function shownRememberSessionKey(tabId: number): string {
  return `shown-remember:${tabId}`;
}

export async function loadShownRemember(tabId: number): Promise<PendingRememberState | null> {
  try {
    const key = shownRememberSessionKey(tabId);
    const stored = await chrome.storage.session.get(key);
    return coercePendingRemember(stored[key]);
  } catch {
    return null;
  }
}

export async function saveShownRemember(tabId: number, state: PendingRememberState): Promise<void> {
  try {
    const clean = coercePendingRemember(state);
    const key = shownRememberSessionKey(tabId);
    if (!clean) {
      await chrome.storage.session.remove(key);
      return;
    }
    if (!(await isConsented())) return;
    await chrome.storage.session.set({ [key]: clean });
  } catch {
    // ignore
  }
}

export async function clearShownRemember(tabId: number): Promise<void> {
  try {
    await chrome.storage.session.remove(shownRememberSessionKey(tabId));
  } catch {
    // ignore
  }
}

function parseRgbColor(raw: string | undefined): { r: number; g: number; b: number; a: number } | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (!s || s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  const srgb = /^color\(\s*srgb\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)(?:\s*\/\s*([0-9.]+)(%?))?\s*\)$/.exec(s);
  if (srgb) {
    const r = Math.min(255, Math.max(0, Number.parseFloat(srgb[1]!) * 255));
    const g = Math.min(255, Math.max(0, Number.parseFloat(srgb[2]!) * 255));
    const b = Math.min(255, Math.max(0, Number.parseFloat(srgb[3]!) * 255));
    const rawA = srgb[4] !== undefined ? Number.parseFloat(srgb[4]) : 1;
    const a = srgb[5] === '%' ? rawA / 100 : rawA;
    return Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)
      ? { r, g, b, a }
      : null;
  }
  const fn = /^rgba?\(\s*([0-9.]+)[,\s]+([0-9.]+)[,\s]+([0-9.]+)(?:\s*[,/]\s*([0-9.]+)(%?))?\s*\)$/.exec(s);
  if (!fn) return null;
  const r = Math.min(255, Math.max(0, Number.parseFloat(fn[1]!)));
  const g = Math.min(255, Math.max(0, Number.parseFloat(fn[2]!)));
  const b = Math.min(255, Math.max(0, Number.parseFloat(fn[3]!)));
  const rawA = fn[4] !== undefined ? Number.parseFloat(fn[4]) : 1;
  const a = fn[5] === '%' ? rawA / 100 : rawA;
  return Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)
    ? { r, g, b, a }
    : null;
}

/**
 * Determines whether the black cat needs a thin light rim outline based on the
 * real computed background colors behind it (NOT the user's light/dark setting).
 * Transparent or unknown backgrounds default to true so the cat stays readable.
 */
export function needsLightCatOutline(bgColors: (string | undefined)[]): boolean {
  for (const raw of bgColors) {
    const parsed = parseRgbColor(raw);
    if (!parsed || parsed.a < 0.5) continue;
    const lum = (0.2126 * parsed.r + 0.7152 * parsed.g + 0.0722 * parsed.b) / 255;
    return lum < 0.5;
  }
  return true;
}
