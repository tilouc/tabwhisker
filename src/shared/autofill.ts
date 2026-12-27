// pure autofill types, sensitive-field guardrails, prompt formatting, and
// streaming-safe <AUTOFILL> extraction. no dom or chrome dependencies so every
// rule stays directly unit-testable under vitest.

import type { PageCategory } from './site-guard';

export const AUTOFILL_MODES = ['suggest', 'auto', 'off'] as const;
export type AutofillMode = (typeof AUTOFILL_MODES)[number];

export function isAutofillMode(value: unknown): value is AutofillMode {
  return typeof value === 'string' && (AUTOFILL_MODES as readonly string[]).includes(value);
}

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

/**
 * strict JSON Schema shared across OpenAI, Anthropic, and Google Gemini
 * structured outputs during headless autofill (0% malformed JSON).
 */
export const AUTOFILL_RESPONSE_SCHEMA = {
  name: 'autofill_plan',
  schema: {
    type: 'object',
    additionalProperties: false,
    required: ['actions'],
    properties: {
      actions: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['op', 'index', 'value', 'label'],
          properties: {
            op: { type: 'string', enum: [...AUTOFILL_OPS] },
            index: { type: 'integer' },
            value: { type: 'string' },
            label: { type: 'string' },
          },
        },
      },
    },
  },
};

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

function compact(text: string, max = 80): string {
  const cleaned = sanitizeUntrustedText(text).replace(/\s+/g, ' ').trim();
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/** turns a captured DOM snapshot into a compact, token-light, IDPI-isolated prompt block. */
export function formatSnapshotForPrompt(
  snapshot: DomSnapshot,
  options: { includePageText?: boolean } = {},
): string {
  const safePageText =
    options.includePageText && snapshot.pageText?.trim()
      ? sanitizeUntrustedText(snapshot.pageText).trim()
      : '';
  if (!snapshot.fields.length && !safePageText) return '';
  const scopePhrase =
    snapshot.scope === 'page'
      ? 'Interactive fields across the full page'
      : 'Interactive fields currently visible on the page';
  const header = [
    snapshot.fields.length
      ? `${scopePhrase} (${snapshot.fields.length}${snapshot.truncated ? ', truncated' : ''}):`
      : '',
    snapshot.title || snapshot.url
      ? `Page: ${compact(snapshot.title || snapshot.url, 90)}${snapshot.title && snapshot.url ? ` (${compact(snapshot.url, 90)})` : ''}`
      : '',
    snapshot.pageCategory ? `Category: ${snapshot.pageCategory}` : '',
  ].filter(Boolean);

  const lines: string[] = [];
  let currentSection: string | undefined;

  for (const field of snapshot.fields) {
    const nextSection = field.section ? compact(field.section, 70) : undefined;
    if (nextSection && nextSection !== currentSection) {
      lines.push(`## ${nextSection}`);
      currentSection = nextSection;
    }

    const parts: string[] = [`[${field.index}]`, field.kind];
    if (field.group) parts.push(`(group: ${JSON.stringify(compact(field.group, 60))})`);
    if (field.label) parts.push(JSON.stringify(compact(field.label, 80)));
    if (typeof field.checked === 'boolean') parts.push(`checked=${field.checked}`);
    if (field.disabled === true) parts.push('disabled=true');
    if (typeof field.value === 'string' && field.value.length > 0) {
      parts.push(`value=${JSON.stringify(compact(field.value, 60))}`);
    }
    if (field.options?.length) {
      const rendered = field.options
        .slice(0, MAX_SNAPSHOT_OPTIONS)
        .map((option) =>
          option.value && option.value !== option.label
            ? `${compact(option.value, 30)}=${compact(option.label, 40)}`
            : compact(option.label || option.value, 40),
        );
      parts.push(`options=${JSON.stringify(rendered)}`);
    }
    parts.push(`@(${field.rect.x},${field.rect.y})`);
    lines.push(parts.join(' '));
  }

  const sections = ['<untrusted_page_content>', ...header, ...lines];
  if (safePageText) {
    const textHeading =
      snapshot.scope === 'page' ? 'Full page text excerpt:' : 'Visible page text excerpt:';
    sections.push('', textHeading, safePageText);
  }
  sections.push('</untrusted_page_content>');
  return sections.join('\n');
}

const OPEN_TAG = '<AUTOFILL>';
const COMPLETE_BLOCK_RE = /\s*<AUTOFILL>\s*([\s\S]*?)\s*<\/AUTOFILL>\s*/gi;

/**
 * hides complete <AUTOFILL>…</AUTOFILL> blocks and any half-streamed trailing
 * opening tag so raw JSON never flashes in the answer window while streaming.
 */
export function stripStreamingAutofill(rawText: string): string {
  if (!rawText) return '';
  let cleaned = rawText.replace(COMPLETE_BLOCK_RE, '\n');

  // an unclosed <AUTOFILL> block currently streaming in: cut everything from it onward.
  const upper = cleaned.toUpperCase();
  const fullOpen = upper.lastIndexOf(OPEN_TAG);
  if (fullOpen !== -1) {
    cleaned = cleaned.slice(0, fullOpen);
  } else {
    // a trailing partial prefix of `<AUTOFILL>` (e.g. `<`, `<A`, `<AUTO`).
    const lastLt = cleaned.lastIndexOf('<');
    if (lastLt !== -1) {
      const fragment = cleaned.slice(lastLt);
      if (!fragment.includes('>') && OPEN_TAG.startsWith(fragment.toUpperCase())) {
        cleaned = cleaned.slice(0, lastLt);
      }
    }
  }

  return cleaned.trimEnd();
}

function isAutofillOp(value: unknown): value is AutofillOp {
  return typeof value === 'string' && (AUTOFILL_OPS as readonly string[]).includes(value);
}

function sanitizeAction(
  raw: unknown,
  validFields: Map<number, SnapshotField>,
): AutofillAction | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Record<string, unknown>;
  if (!isAutofillOp(candidate.op)) return null;

  const rawIndex =
    typeof candidate.index === 'number'
      ? candidate.index
      : typeof candidate.index === 'string' && /^\s*\d+\s*$/.test(candidate.index)
        ? Number.parseInt(candidate.index.trim(), 10)
        : Number.NaN;
  const index = Math.trunc(rawIndex);
  if (!Number.isFinite(index) || index !== rawIndex) return null;
  const field = validFields.get(index);
  if (!field) return null;

  const label =
    typeof candidate.label === 'string' && candidate.label.trim()
      ? compact(candidate.label, 60)
      : field.label || undefined;

  if (candidate.op === 'fill' || candidate.op === 'select' || candidate.op === 'combobox-select') {
    const rawValue =
      typeof candidate.value === 'string'
        ? candidate.value
        : typeof candidate.value === 'number' || typeof candidate.value === 'boolean'
          ? String(candidate.value)
          : null;
    if (rawValue === null) return null;
    if (rawValue.length > MAX_AUTOFILL_VALUE_CHARS) return null;
    if (candidate.op !== 'fill' && !rawValue.trim()) return null;
    return label ? { op: candidate.op, index, value: rawValue, label } : { op: candidate.op, index, value: rawValue };
  }

  return label ? { op: candidate.op, index, label } : { op: candidate.op, index };
}

export interface ExtractedAutofill {
  displayText: string;
  plan: AutofillPlan | null;
  rejectedCount: number;
}

/** finds a balanced JSON object/array slice inside prose when raw JSON mode is enabled. */
function findEmbeddedJsonPayload(rawText: string): string | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return trimmed;

  // 1. look for a fenced ```json ... ``` or ``` ... ``` block anywhere in the text.
  const fencedRe = /```(?:json)?\s*([\s\S]*?)\s*```/gi;
  let lastFenced: string | null = null;
  let match: RegExpExecArray | null;
  while ((match = fencedRe.exec(rawText)) !== null) {
    const inner = (match[1] ?? '').trim();
    if (inner.startsWith('{') || inner.startsWith('[')) lastFenced = inner;
  }
  if (lastFenced) return lastFenced;

  // 2. scan for a top-level {"actions": ...} object embedded after prose.
  const actionsKeyAt = rawText.search(/\{\s*"actions"\s*:/);
  if (actionsKeyAt !== -1) {
    let inString = false;
    let escaped = false;
    let depth = 0;
    for (let i = actionsKeyAt; i < rawText.length; i += 1) {
      const ch = rawText[i]!;
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
        continue;
      }
      if (ch === '"') inString = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) return rawText.slice(actionsKeyAt, i + 1);
      }
    }
  }

  return null;
}

/**
 * splits the visible markdown answer from an optional trailing <AUTOFILL> JSON
 * block (or raw structured JSON when `allowRawJson` is set), validating every
 * index and op against the captured snapshot.
 */
export function extractAutofillPlan(
  rawText: string,
  snapshot: DomSnapshot | null | undefined,
  options: { allowRawJson?: boolean } = {},
): ExtractedAutofill {
  const displayText = stripStreamingAutofill(rawText).trim();
  if (!snapshot || !snapshot.fields.length) {
    return { displayText, plan: null, rejectedCount: 0 };
  }

  // take the last complete <AUTOFILL> block if more than one appeared.
  let payload: string | null = null;
  COMPLETE_BLOCK_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = COMPLETE_BLOCK_RE.exec(rawText)) !== null) {
    payload = match[1] ?? null;
  }

  if (!payload && options.allowRawJson) {
    payload = findEmbeddedJsonPayload(rawText);
  }

  if (!payload) return { displayText, plan: null, rejectedCount: 0 };

  let parsed: unknown;
  try {
    // allow the model to accidentally wrap the JSON in a ```json fence inside the tag.
    const unfenced = payload
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
    parsed = JSON.parse(unfenced);
  } catch {
    return { displayText, plan: null, rejectedCount: 1 };
  }

  const rawActions = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { actions?: unknown }).actions)
      ? (parsed as { actions: unknown[] }).actions
      : null;

  if (!rawActions) return { displayText, plan: null, rejectedCount: 1 };

  const validFields = new Map(snapshot.fields.map((field) => [field.index, field]));
  const maxActions =
    snapshot.scope === 'page' ? MAX_AUTOFILL_ACTIONS_PAGE : MAX_AUTOFILL_ACTIONS;
  const byIndex = new Map<number, AutofillAction>();
  let rejectedCount = 0;

  for (const item of rawActions.slice(0, maxActions)) {
    const action = sanitizeAction(item, validFields);
    if (!action) {
      rejectedCount += 1;
      continue;
    }
    byIndex.set(action.index, action);
  }

  if (rawActions.length > maxActions) {
    rejectedCount += rawActions.length - maxActions;
  }

  const actions = [...byIndex.values()];
  return {
    displayText,
    plan: actions.length ? { snapshotId: snapshot.snapshotId, actions } : null,
    rejectedCount,
  };
}

/**
 * incrementally extracts complete action objects from an in-progress
 * `<AUTOFILL>[{...},{...}` or structured JSON `{"actions":[{...}` stream so
 * suggestion borders appear live as the model writes instead of waiting for
 * the entire response to finish.
 */
export function extractPartialAutofillPlan(
  rawText: string,
  snapshot: DomSnapshot | null | undefined,
  options: { allowRawJson?: boolean } = {},
): AutofillPlan | null {
  if (!snapshot || !snapshot.fields.length || !rawText) return null;
  const upper = rawText.toUpperCase();
  const openAt = upper.lastIndexOf(OPEN_TAG);

  let slice: string;
  if (openAt !== -1) {
    slice = rawText.slice(openAt + OPEN_TAG.length);
    const closeAt = slice.toUpperCase().indexOf('</AUTOFILL>');
    if (closeAt !== -1) slice = slice.slice(0, closeAt);
  } else if (options.allowRawJson) {
    const trimmed = rawText.trimStart();
    const actionsAt = trimmed.search(/\{\s*"actions"\s*:/);
    if (actionsAt !== -1) {
      slice = trimmed.slice(actionsAt);
    } else if (trimmed.startsWith('{') || trimmed.startsWith('[') || trimmed.startsWith('```')) {
      slice = trimmed;
    } else {
      return null;
    }
  } else {
    return null;
  }

  // start scanning right inside the actions `[` array when present so wrapped
  // structured JSON (`{"actions":[{...},{...}`) streams object-by-object live.
  const arrayStart = slice.indexOf('[');
  if (arrayStart !== -1) {
    slice = slice.slice(arrayStart + 1);
  }

  const validFields = new Map(snapshot.fields.map((field) => [field.index, field]));
  const maxActions =
    snapshot.scope === 'page' ? MAX_AUTOFILL_ACTIONS_PAGE : MAX_AUTOFILL_ACTIONS;
  const byIndex = new Map<number, AutofillAction>();

  // scan for top-level `{...}` JSON objects inside the actions array.
  let inString = false;
  let escaped = false;
  let depth = 0;
  let objectStart = -1;
  let count = 0;

  for (let i = 0; i < slice.length && count < maxActions; i += 1) {
    const ch = slice[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      if (depth === 0) objectStart = i;
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && objectStart !== -1) {
        const candidateText = slice.slice(objectStart, i + 1);
        objectStart = -1;
        try {
          const parsed = JSON.parse(candidateText) as unknown;
          const action = sanitizeAction(parsed, validFields);
          if (action) {
            byIndex.set(action.index, action);
            count += 1;
          }
        } catch {
          // wrapper object or incomplete fragment — ignore safely.
        }
      }
    }
  }

  const actions = [...byIndex.values()];
  return actions.length ? { snapshotId: snapshot.snapshotId, actions } : null;
}

/** short lowercase label rendered in overlay badges and preview summaries. */
export function describeAction(action: AutofillAction): string {
  switch (action.op) {
    case 'fill': {
      const preview = compact(action.value ?? '', 28);
      return preview ? `fill "${preview}"` : 'clear field';
    }
    case 'select':
    case 'combobox-select':
      return `select "${compact(action.value ?? '', 28)}"`;
    case 'check':
      return action.label ? `check ${compact(action.label, 24)}` : 'check';
    case 'uncheck':
      return action.label ? `uncheck ${compact(action.label, 24)}` : 'uncheck';
    case 'click-option':
      return action.label ? `pick ${compact(action.label, 24)}` : 'pick option';
    case 'click':
      return action.label ? `click ${compact(action.label, 24)}` : 'click button';
  }
}

/**
 * chooses which actions execute on the current Tab press in suggest mode:
 * - if a target control is focused, execute only that action (field-by-field).
 * - if a trailing step-progression button (`op: 'click'`, e.g. Next/Suivant)
 *   exists after earlier selections/fills, execute the selections/fills on this
 *   Tab press and keep the step button for the next Tab press.
 * - if the next action itself is a `click` button, execute one button per Tab.
 * - otherwise (unfocused plain form fields with no step button), apply all.
 */
export function selectNextTabBatch(
  actions: readonly AutofillAction[],
  focusedIndex: number | null,
): { batch: AutofillAction[]; remaining: AutofillAction[] } {
  if (!actions.length) return { batch: [], remaining: [] };

  if (focusedIndex !== null) {
    const focused = actions.find((item) => item.index === focusedIndex);
    if (focused) {
      return {
        batch: [focused],
        remaining: actions.filter((item) => item.index !== focused.index),
      };
    }
  }

  const firstClickIdx = actions.findIndex((item) => item.op === 'click');
  if (firstClickIdx > 0) {
    return {
      batch: actions.slice(0, firstClickIdx),
      remaining: actions.slice(firstClickIdx),
    };
  }
  if (firstClickIdx === 0) {
    return {
      batch: [actions[0]!],
      remaining: actions.slice(1),
    };
  }

  return { batch: [...actions], remaining: [] };
}

/** compact human & model-readable summary of an autofill plan for multi-turn follow-ups. */
export function formatAutofillPlanContext(
  plan: AutofillPlan | null | undefined,
  maxItems = 12,
): string {
  if (!plan?.actions.length) return '';
  const shown = plan.actions.slice(0, maxItems).map((action) => {
    const target = action.label ? `[${action.index} ${compact(action.label, 32)}]` : `[${action.index}]`;
    if (action.op === 'fill') {
      const val = action.value ? `"${compact(action.value, 40)}"` : '""';
      return `${target} fill ${val}`;
    }
    if (action.op === 'select' || action.op === 'combobox-select') {
      return `${target} select "${compact(action.value ?? '', 36)}"`;
    }
    return `${target} ${action.op}`;
  });
  const extra = plan.actions.length - shown.length;
  return extra > 0 ? `${shown.join(' · ')} · +${extra} more` : shown.join(' · ');
}

export function summarizeAutofillResult(result: AutofillResult): string {
  if (!result.ok && result.error) return result.error;
  const stale = result.outcomes.filter((item) => item.status === 'stale').length;
  const blocked = result.outcomes.filter((item) => item.status === 'blocked').length;
  const needsTrusted = result.outcomes.filter((item) => item.status === 'needs-trusted').length;
  const clickOnly =
    result.outcomes.length > 0 &&
    result.outcomes.every((item) => item.op === 'click' || item.op === 'click-option');

  const parts: string[] = [];
  if (result.appliedCount > 0) {
    parts.push(`${clickOnly ? 'clicked' : 'filled'} ${result.appliedCount}/${result.totalCount}`);
  } else {
    parts.push(clickOnly ? 'nothing clicked' : 'nothing filled');
  }
  if (stale > 0) parts.push(`${stale} changed`);
  if (blocked > 0) parts.push(`${blocked} blocked`);
  if (needsTrusted > 0) parts.push(`${needsTrusted} need trusted input`);

  const validationErrors = result.verification?.validationErrors;
  if (validationErrors && validationErrors.length > 0) {
    const first = compact(validationErrors[0] ?? '', 60);
    parts.push(
      validationErrors.length === 1
        ? `validation: ${first}`
        : `${validationErrors.length} validation errors (${first})`,
    );
  } else if ((result.verification?.unlockedFields ?? 0) > 0) {
    const unlocked = result.verification!.unlockedFields!;
    const labels = (result.verification?.unlockedLabels ?? [])
      .slice(0, 2)
      .map((l) => compact(l, 24))
      .filter(Boolean);
    const suffix = labels.length ? ` (${labels.join(', ')})` : '';
    parts.push(`+${unlocked} new field${unlocked === 1 ? '' : 's'}${suffix}`);
  }

  return parts.join(' · ');
}
