// pure dom-snapshot types, sensitive-field guardrails, and text sanitization
// shared by snapshot.ts, autofill-exec.ts, frame-merge.ts, site-guard.ts, and prompts.ts.

import type { PageCategory } from './site-guard';

export const AUTOFILL_SCOPES = ['page', 'viewport'] as const;
export type AutofillScope = (typeof AUTOFILL_SCOPES)[number];

export function isAutofillScope(value: unknown): value is AutofillScope {
  return typeof value === 'string' && (AUTOFILL_SCOPES as readonly string[]).includes(value);
}

export type FieldKind =
  | 'text'
  | 'textarea'
  | 'contenteditable'
  | 'radio'
  | 'checkbox'
  | 'switch'
  | 'select'
  | 'combobox'
  | 'option'
  | 'button'
  | 'range'
  | 'date'
  | 'time'
  | 'code-editor';

export interface SnapshotOption {
  value: string;
  label: string;
}

export interface NormalizedRect {
  /** viewport-normalized coordinates in 0..1000 so they survive image downscaling. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SnapshotField {
  index: number;
  kind: FieldKind;
  /** HTML input type when applicable (`text`, `email`, `tel`, `url`, etc.). */
  inputType?: string;
  /** HTML autocomplete attribute token(s) when present. */
  autocomplete?: string;
  label: string;
  /** nearest semantic section heading (e.g. "Shipping Address" vs "Billing Address"). */
  section?: string;
  group?: string;
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  options?: SnapshotOption[];
  rect: NormalizedRect;
}

export interface DomSnapshot {
  snapshotId: string;
  url: string;
  title: string;
  viewport: { width: number; height: number };
  /** whether the snapshot scanned only the current viewport or the entire scrollable page. */
  scope?: AutofillScope;
  fields: SnapshotField[];
  truncated: boolean;
  /** compact visible text excerpt of the page for fast DOM-first autofill. */
  pageText?: string;
  /** verified page category inferred from URL, title, and DOM controls. */
  pageCategory?: PageCategory;
  /** true when a visible CAPTCHA / anti-bot widget iframe or container was observed. */
  hasCaptchaFrame?: boolean;
  /** true when visible inputs consist exclusively of password/credential fields. */
  hasPasswordOnlyForm?: boolean;
  /** true when any visible payment card field was observed before sensitive-field filtering. */
  hasCardFieldInForm?: boolean;
}

export const AUTOFILL_OPS = [
  'fill',
  'select',
  'check',
  'uncheck',
  'click-option',
  'click',
  'combobox-select',
] as const;

export type AutofillOp = (typeof AUTOFILL_OPS)[number];

export interface AutofillAction {
  op: AutofillOp;
  index: number;
  value?: string;
  label?: string;
}

export interface AutofillPlan {
  snapshotId: string;
  actions: AutofillAction[];
}

export type AutofillActionStatus =
  | 'applied'
  | 'stale'
  | 'blocked'
  | 'needs-trusted'
  | 'failed';

export interface AutofillActionOutcome {
  index: number;
  op: AutofillOp;
  status: AutofillActionStatus;
  detail?: string;
}

export interface AutofillVerification {
  /** newly visible inline validation or alert messages observed after applying actions. */
  validationErrors?: string[];
  /** count of newly revealed or newly unlocked interactive controls (e.g. dependent dropdowns). */
  unlockedFields?: number;
  /** short labels of up to 4 newly revealed or unlocked controls. */
  unlockedLabels?: string[];
}

export interface AutofillResult {
  ok: boolean;
  applyId?: string;
  appliedCount: number;
  totalCount: number;
  remainingCount?: number;
  outcomes: AutofillActionOutcome[];
  verification?: AutofillVerification;
  error?: string;
}

export interface UndoResult {
  ok: boolean;
  restoredCount: number;
  error?: string;
}

export const MAX_SNAPSHOT_FIELDS = 100;
export const MAX_SNAPSHOT_FIELDS_PAGE = 250;
export const MAX_SNAPSHOT_OPTIONS = 25;
export const MAX_AUTOFILL_ACTIONS = 16;
export const MAX_AUTOFILL_ACTIONS_PAGE = 80;
export const MAX_AUTOFILL_VALUE_CHARS = 8_000;

// strips invisible/spoofing Unicode characters commonly abused for indirect
// prompt injection (Unicode tag block U+E0000..U+E007F, zero-width & bidi
// override controls, soft hyphens, and non-printable C0/C1 control chars).
const INVISIBLE_INJECTION_RE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]|\uDB40[\uDC00-\uDC7F]/g;

const DELIMITER_BREAKOUT_RE = /<\/?(?:untrusted_page_content|autofill|next_actions)\b[^>]*>/gi;

/**
 * sanitizes untrusted web DOM text before putting it into an LLM prompt,
 * stripping invisible Unicode spoofing characters and escaping tag breakouts.
 */
export function sanitizeUntrustedText(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(INVISIBLE_INJECTION_RE, '')
    .replace(DELIMITER_BREAKOUT_RE, (match) => match.replace(/</g, '[').replace(/>/g, ']'));
}

export interface FieldSafetyInput {
  tagName?: string;
  inputType?: string;
  role?: string;
  autocomplete?: string;
  name?: string;
  id?: string;
  label?: string;
  placeholder?: string;
  section?: string;
  group?: string;
  text?: string;
}

const BLOCKED_INPUT_TYPES = new Set([
  'password',
  'file',
  'hidden',
  'submit',
  'image',
  'reset',
]);

const SENSITIVE_AUTOCOMPLETE_RE =
  /\b(current-password|new-password|one-time-code|cc-name|cc-given-name|cc-additional-name|cc-family-name|cc-number|cc-exp|cc-exp-month|cc-exp-year|cc-csc|cc-type)\b/i;

const SENSITIVE_FIELD_TEXT_RE =
  /\b(password|passwd|passcode|mot\s*de\s*passe|mdp|code\s*secret|code\s*confidentiel|cvv2?|cvc|ccv|csc|cryptogramme|card\s*number|credit\s*card|debit\s*card|cardholder|card\s*holder|name\s*on\s*card|carte\s*bancaire|carte\s*de\s*credit|carte\s*de\s*paiement|carte\s*bleue|numero\s*cb|num\s*cb|numero\s*de\s*carte|n\s*de\s*carte|num\s*carte(?!\s*(?:etudiant|student|vitale|identite|identity|sejour|bus|transport|fidelite|loyalty|bibliotheque|library)\b)|titulaire\s*de\s*la\s*carte|expiry\s*date|expiration\s*date|date\s*d\s*expiration|security\s*code|iban|bic|swift|rib|coordonnees\s*bancaires|numero\s*de\s*compte(?:\s*bancaire)?|num\s*de\s*compte(?:\s*bancaire)?|sort\s*code|routing\s*number|social\s*security|ssn|tax\s*id|ein|ni\s*number|nir|insee|numero\s*de\s*secu(?:rite\s*sociale)?|n\s*de\s*secu(?:rite\s*sociale)?|num\s*de\s*secu(?:rite\s*sociale)?|securite\s*sociale|carte\s*vitale|numero\s*fiscal|num\s*fiscal|spi|avis\s*d\s*imposition|passport\s*number|numero\s*de\s*passeport|numero\s*de\s*carte\s*d\s*identite|titre\s*de\s*sejour|driver\s*s?\s*license|one\s*time\s*code|otp|2fa|a2f|two\s*factor|authenticator\s*code|verification\s*code|code\s*de\s*verification|code\s*recu\s*par\s*sms|code\s*pin|pin|seed\s*phrase|recovery\s*phrase|mnemonic|private\s*key|secret\s*key|api\s*key|access\s*token|bearer\s*token|cle\s*privee|cle\s*api)\b/i;

const DESTRUCTIVE_ACTION_TEXT_RE =
  /^\s*(?:pay(?:\s+now)?(?:\s+[\p{Sc}$€£¥]?\s*\d[\d.,\s]*[\p{Sc}$€£¥]?)?|payer(?:\s+maintenant)?(?:\s+[\p{Sc}$€£¥]?\s*\d[\d.,\s]*[\p{Sc}$€£¥]?)?|buy(?:\s+now)?|acheter(?:\s+maintenant)?|purchase|checkout|proceed\s+to\s+checkout|commander|passer\s+commande|place\s+order|confirm\s+order|complete\s+order|submit\s+order|complete\s+purchase|valider\s+la\s+commande|confirmer\s+la\s+commande|valider\s+le\s+paiement|confirmer\s+le\s+paiement|donate|faire\s+un\s+don|transfer(?:\s+funds)?|wire(?:\s+money)?|send\s+money|virement|envoyer\s+l['’]argent|subscribe(?:\s+now)?|s['’]abonner|authorize(?:\s+access)?|grant\s+access|approve\s+access|autoriser\s+l['’]acc[èe]s|delete(?:\s+(?:account|all|permanently|profile|workspace|project|item|post|message))?|supprimer(?:\s+(?:le\s+compte|tout|d[eé]finitivement))?|confirmer\s+la\s+suppression|remove\s+account|close\s+account|fermer\s+le\s+compte|cl[ôo]turer(?:\s+le\s+compte)?|deactivate(?:\s+account)?|d[eé]sactiver(?:\s+le\s+compte)?|erase(?:\s+all)?|effacer\s+tout|purge|revoke(?:\s+access)?|r[eé]voquer(?:\s+l['’]acc[èe]s)?|cancel\s+subscription|r[eé]silier|unsubscribe|se\s+d[eé]sabonner|log\s*out|sign\s*out|d[eé]connexion|se\s+d[eé]connecter|turn\s+in|hand\s+in|rendre\s+le\s+devoir|finish\s+attempt|terminer\s+(?:la\s+tentative|le\s+test|l['’]examen)|end\s+(?:exam|test|attempt)|final\s+submit|soumettre\s+d[eé]finitivement|envoyer\s+d[eé]finitivement|publish|publier)\s*[!→➔➜›»>….]*\s*$/iu;

const STEP_ADVANCE_LABEL_RE =
  /^\s*(?:next(?:\s+(?:question|step|page|item))?|continue|proceed|check(?:\s+answer)?|verify|validate|confirm|save\s*(?:&|and)\s*(?:continue|next)|suivant|question\s+suivante|[eé]tape\s+suivante|continuer|v[eé]rifier|valider|confirmer|passer\s+[àa]\s+la\s+suite|avancer|submit(?:\s+answer)?|send\s+answer|ok|done|got\s+it)\s*[→➔➜›»>…]*\s*$/i;

/** recognizes safe progression/confirmation button labels (EN & FR). */
export function isStepAdvanceLabel(label: string | null | undefined): boolean {
  if (!label) return false;
  const cleaned = label.replace(/\s+/g, ' ').trim();
  if (!cleaned || cleaned.length > 48) return false;
  return STEP_ADVANCE_LABEL_RE.test(cleaned);
}

/**
 * decides whether a field or control must stay out of snapshots and autofill.
 * checked both during collection (never indexed) and again before execution.
 */
export function isSensitiveField(meta: FieldSafetyInput): boolean {
  const tag = (meta.tagName ?? '').trim().toLowerCase();
  const inputType = (meta.inputType ?? '').trim().toLowerCase();
  // <input type="submit|password|file|hidden|image|reset"> stays blocked;
  // <button type="submit"> (e.g. "Next" / "Valider") is judged by action text,
  // while <button type="reset"> remains blocked.
  if (inputType) {
    if (inputType === 'reset') return true;
    if ((!tag || tag === 'input') && BLOCKED_INPUT_TYPES.has(inputType)) return true;
  }

  const autocomplete = (meta.autocomplete ?? '').trim();
  if (autocomplete && SENSITIVE_AUTOCOMPLETE_RE.test(autocomplete)) return true;

  const role = (meta.role ?? '').trim().toLowerCase();
  const isActionControl =
    tag === 'button' ||
    role === 'button' ||
    tag === 'a' ||
    (tag === 'input' && inputType === 'button');

  const combined = (
    isActionControl
      ? [meta.name, meta.id, meta.label, meta.placeholder]
      : [meta.name, meta.id, meta.label, meta.placeholder, meta.section, meta.group]
  )
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .join(' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/°/g, ' ')
    .replace(/[_'’‘-]+/g, ' ')
    .replace(/\s+/g, ' ');
  if (combined && SENSITIVE_FIELD_TEXT_RE.test(combined)) return true;

  if (isActionControl) {
    const candidates = [meta.label, meta.text]
      .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
      .map((part) => part.replace(/\s+/g, ' ').trim());
    if (candidates.some((text) => DESTRUCTIVE_ACTION_TEXT_RE.test(text))) return true;
  }

  return false;
}
