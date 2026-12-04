// pure autofill types, sensitive-field guardrails, prompt formatting, and
// streaming-safe <AUTOFILL> extraction. no dom or chrome dependencies so every
// rule stays directly unit-testable under vitest.

export const AUTOFILL_MODES = ['suggest', 'auto', 'off'] as const;
export type AutofillMode = (typeof AUTOFILL_MODES)[number];

export function isAutofillMode(value: unknown): value is AutofillMode {
  return typeof value === 'string' && (AUTOFILL_MODES as readonly string[]).includes(value);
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
  label: string;
  group?: string;
  value?: string;
  checked?: boolean;
  options?: SnapshotOption[];
  rect: NormalizedRect;
}

export interface DomSnapshot {
  snapshotId: string;
  url: string;
  title: string;
  viewport: { width: number; height: number };
  fields: SnapshotField[];
  truncated: boolean;
  /** compact visible text excerpt of the page for fast DOM-first autofill. */
  pageText?: string;
}

export const AUTOFILL_OPS = [
  'fill',
  'select',
  'check',
  'uncheck',
  'click-option',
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
  | 'applied-cdp'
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

export interface AutofillResult {
  ok: boolean;
  applyId?: string;
  appliedCount: number;
  totalCount: number;
  remainingCount?: number;
  outcomes: AutofillActionOutcome[];
  error?: string;
}

export interface UndoResult {
  ok: boolean;
  restoredCount: number;
  error?: string;
}

export const MAX_SNAPSHOT_FIELDS = 100;
export const MAX_SNAPSHOT_OPTIONS = 25;
export const MAX_AUTOFILL_ACTIONS = 16;
export const MAX_AUTOFILL_VALUE_CHARS = 8_000;

export interface FieldSafetyInput {
  tagName?: string;
  inputType?: string;
  role?: string;
  autocomplete?: string;
  name?: string;
  id?: string;
  label?: string;
  placeholder?: string;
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
  /\b(password|passwd|passcode|mot\s*de\s*passe|cvv|cvc|csc|card\s*number|credit\s*card|debit\s*card|carte\s*bancaire|num[eé]ro\s*de\s*carte|expiration\s*date|security\s*code|iban|bic|routing\s*number|social\s*security|ssn|one[- ]?time[- ]?code|otp|2fa|two[- ]?factor|authenticator\s*code|verification\s*code|pin\s*code)\b/i;

const DESTRUCTIVE_ACTION_TEXT_RE =
  /^\s*(pay(\s+now)?|buy(\s+now)?|purchase|checkout|place\s+order|confirm\s+order|complete\s+order|submit\s+order|delete\s+account|close\s+account|transfer\s+funds|wire\s+money|turn\s+in|finish\s+attempt)\s*$/i;

/**
 * decides whether a field or control must stay out of snapshots and autofill.
 * checked both during collection (never indexed) and again before execution.
 */
export function isSensitiveField(meta: FieldSafetyInput): boolean {
  const inputType = (meta.inputType ?? '').trim().toLowerCase();
  if (inputType && BLOCKED_INPUT_TYPES.has(inputType)) return true;

  const autocomplete = (meta.autocomplete ?? '').trim();
  if (autocomplete && SENSITIVE_AUTOCOMPLETE_RE.test(autocomplete)) return true;

  const combined = [meta.name, meta.id, meta.label, meta.placeholder]
    .filter((part): part is string => typeof part === 'string' && part.trim().length > 0)
    .join(' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ');
  if (combined && SENSITIVE_FIELD_TEXT_RE.test(combined)) return true;

  const tag = (meta.tagName ?? '').trim().toLowerCase();
  const role = (meta.role ?? '').trim().toLowerCase();
  const isActionControl = tag === 'button' || role === 'button';
  if (isActionControl) {
    const actionLabel = (meta.label || meta.text || '').trim();
    if (actionLabel && DESTRUCTIVE_ACTION_TEXT_RE.test(actionLabel)) return true;
  }

  return false;
}

function compact(text: string, max = 80): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

/** turns a captured DOM snapshot into a compact, token-light prompt block. */
export function formatSnapshotForPrompt(
  snapshot: DomSnapshot,
  options: { includePageText?: boolean } = {},
): string {
  if (!snapshot.fields.length) return '';
  const header = [
    `Interactive fields currently visible on the page (${snapshot.fields.length}${snapshot.truncated ? ', truncated' : ''}):`,
    snapshot.title || snapshot.url
      ? `Page: ${compact(snapshot.title || snapshot.url, 90)}${snapshot.title && snapshot.url ? ` (${compact(snapshot.url, 90)})` : ''}`
      : '',
  ].filter(Boolean);

  const lines = snapshot.fields.map((field) => {
    const parts: string[] = [`[${field.index}]`, field.kind];
    if (field.group) parts.push(`(group: ${JSON.stringify(compact(field.group, 60))})`);
    if (field.label) parts.push(JSON.stringify(compact(field.label, 80)));
    if (typeof field.checked === 'boolean') parts.push(`checked=${field.checked}`);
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
    return parts.join(' ');
  });

  const sections = [...header, ...lines];
  if (options.includePageText && snapshot.pageText?.trim()) {
    sections.push('', 'Visible page text excerpt:', snapshot.pageText.trim());
  }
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

  const index = typeof candidate.index === 'number' ? Math.trunc(candidate.index) : Number.NaN;
  if (!Number.isFinite(index) || index !== candidate.index) return null;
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

/**
 * splits the visible markdown answer from an optional trailing <AUTOFILL> JSON
 * block, validating every index and op against the captured snapshot.
 */
export function extractAutofillPlan(
  rawText: string,
  snapshot: DomSnapshot | null | undefined,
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
  const byIndex = new Map<number, AutofillAction>();
  let rejectedCount = 0;

  for (const item of rawActions.slice(0, MAX_AUTOFILL_ACTIONS)) {
    const action = sanitizeAction(item, validFields);
    if (!action) {
      rejectedCount += 1;
      continue;
    }
    byIndex.set(action.index, action);
  }

  if (rawActions.length > MAX_AUTOFILL_ACTIONS) {
    rejectedCount += rawActions.length - MAX_AUTOFILL_ACTIONS;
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
 * `<AUTOFILL>[{...},{...}` stream so suggestion borders can appear live as the
 * model writes instead of waiting for the entire response to finish.
 */
export function extractPartialAutofillPlan(
  rawText: string,
  snapshot: DomSnapshot | null | undefined,
): AutofillPlan | null {
  if (!snapshot || !snapshot.fields.length || !rawText) return null;
  const upper = rawText.toUpperCase();
  const openAt = upper.lastIndexOf(OPEN_TAG);
  if (openAt === -1) return null;

  let slice = rawText.slice(openAt + OPEN_TAG.length);
  const closeAt = slice.toUpperCase().indexOf('</AUTOFILL>');
  if (closeAt !== -1) slice = slice.slice(0, closeAt);

  const validFields = new Map(snapshot.fields.map((field) => [field.index, field]));
  const byIndex = new Map<number, AutofillAction>();

  // scan for top-level `{...}` JSON objects inside the array/wrapper.
  let inString = false;
  let escaped = false;
  let depth = 0;
  let objectStart = -1;
  let count = 0;

  for (let i = 0; i < slice.length && count < MAX_AUTOFILL_ACTIONS; i += 1) {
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
  }
}

export function summarizeAutofillResult(result: AutofillResult): string {
  if (!result.ok && result.error) return result.error;
  const stale = result.outcomes.filter((item) => item.status === 'stale').length;
  const blocked = result.outcomes.filter((item) => item.status === 'blocked').length;
  const needsTrusted = result.outcomes.filter((item) => item.status === 'needs-trusted').length;
  const cdpUsed = result.outcomes.filter((item) => item.status === 'applied-cdp').length;

  const parts: string[] = [];
  if (result.appliedCount > 0) {
    parts.push(`filled ${result.appliedCount}/${result.totalCount}`);
    if (cdpUsed > 0) parts.push(`${cdpUsed} via cdp`);
  } else {
    parts.push('nothing filled');
  }
  if (stale > 0) parts.push(`${stale} changed`);
  if (blocked > 0) parts.push(`${blocked} blocked`);
  if (needsTrusted > 0) parts.push(`${needsTrusted} need cdp`);
  return parts.join(' · ');
}
