// scans the active page (including open shadow roots and same-origin iframes)
// for visible interactive inputs and builds a compact indexed snapshot.
//
// element references stay in memory behind WeakRefs keyed by snapshotId — we
// never mutate page DOM attributes to track targets.

import {
  isSensitiveField,
  isStepAdvanceLabel,
  MAX_SNAPSHOT_FIELDS,
  MAX_SNAPSHOT_FIELDS_PAGE,
  MAX_SNAPSHOT_OPTIONS,
  sanitizeUntrustedText,
  type AutofillScope,
  type DomSnapshot,
  type FieldKind,
  type FieldSafetyInput,
  type SnapshotField,
  type SnapshotOption,
} from '~/shared/autofill';
import {
  computeFormMatchContext,
  hasKnownPersonField,
  isCardLikeField,
  isFieldVisiblyFillable,
  type FormFieldSummary,
} from '~/shared/memory';
import { classifyPageCategory } from '~/shared/site-guard';

export interface ResolvedElement {
  element: HTMLElement;
  /** when an <input> is visually hidden (sr-only), its visible <label> is the click/border target. */
  visualTarget: HTMLElement;
  /** offset of the element's owning iframe relative to the top viewport. */
  frameOffset: { x: number; y: number };
}

interface StoredTarget {
  element: WeakRef<HTMLElement>;
  visualTarget: WeakRef<HTMLElement>;
  frameElement: WeakRef<HTMLIFrameElement> | null;
}

const MAX_RETAINED_SNAPSHOTS = 2;
const snapshotRegistry = new Map<string, Map<number, StoredTarget>>();
let snapshotCounter = 0;

function trimText(value: string | null | undefined, max = 80): string {
  if (!value) return '';
  const cleaned = sanitizeUntrustedText(value).replace(/\s+/g, ' ').trim();
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

let activeSnapshotHostEl: Element | null = null;

function isInsideHost(
  el: Element,
  hostEl: Element | null,
  hostId = 'tabwhisker-host',
): boolean {
  if (hostEl) return el === hostEl || hostEl.contains(el);
  if (activeSnapshotHostEl) return el === activeSnapshotHostEl || activeSnapshotHostEl.contains(el);
  if (el.id === hostId) return true;
  // Walk ancestors without CSS selector interpolation for safe fallback when no hostEl ref exists.
  let cur: Element | null = el.parentElement;
  while (cur) {
    if (cur.id === hostId) return true;
    cur = cur.parentElement;
  }
  return false;
}

/**
 * traverses both open and closed shadow roots (Chrome MV3 content scripts expose
 * `chrome.dom.openOrClosedShadowRoot` with zero extra manifest permissions).
 */
export function getAccessibleShadowRoot(el: Element, hostId = 'tabwhisker-host'): ShadowRoot | null {
  if (isInsideHost(el, null, hostId)) return null;
  try {
    if (
      isHtmlElement(el) &&
      typeof chrome !== 'undefined' &&
      typeof chrome.dom?.openOrClosedShadowRoot === 'function'
    ) {
      return chrome.dom.openOrClosedShadowRoot(el) ?? null;
    }
  } catch {
    // ignore and fall back to standard open shadowRoot
  }
  const firefoxProp = (el as Element & { openOrClosedShadowRoot?: ShadowRoot | null })
    .openOrClosedShadowRoot;
  return firefoxProp ?? el.shadowRoot ?? null;
}

/** detects the currently active top-layer modal (<dialog open> or aria-modal dialog). */
function findActiveModalContainer(hostId: string): HTMLElement | null {
  const candidates: HTMLElement[] = [];
  for (const el of document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"]')) {
    if (!isHtmlElement(el)) continue;
    if (isInsideHost(el, null, hostId)) continue;
    if (isElementHidden(el)) continue;
    candidates.push(el);
  }
  if (!candidates.length) return null;
  // prefer the last opened modal (highest in top-layer / paint stack).
  return candidates[candidates.length - 1] ?? null;
}

function parseCssAlpha(color: string | undefined): number {
  if (!color) return 1;
  const lower = color.trim().toLowerCase();
  if (lower === 'transparent') return 0;
  const slash = /\/\s*([0-9.]+)(%?)\s*\)$/.exec(lower);
  if (slash) {
    const n = Number.parseFloat(slash[1]!);
    return Number.isFinite(n) ? (slash[2] === '%' ? n / 100 : n) : 1;
  }
  const rgba = /^rgba\([^,]+,[^,]+,[^,]+,\s*([0-9.]+)\s*\)$/.exec(lower);
  if (rgba) {
    const n = Number.parseFloat(rgba[1]!);
    return Number.isFinite(n) ? n : 1;
  }
  return 1;
}

interface SnapshotDomCaches {
  styles: WeakMap<Element, CSSStyleDeclaration | null>;
  rects: WeakMap<Element, DOMRect>;
  concealed: WeakMap<Element, boolean>;
}

function createDomCaches(): SnapshotDomCaches {
  return {
    styles: new WeakMap(),
    rects: new WeakMap(),
    concealed: new WeakMap(),
  };
}

function cachedComputedStyle(el: Element, caches?: SnapshotDomCaches): CSSStyleDeclaration | null {
  if (caches?.styles.has(el)) return caches.styles.get(el) ?? null;
  const style = safeComputedStyle(el);
  caches?.styles.set(el, style);
  return style;
}

function cachedRect(el: Element, caches?: SnapshotDomCaches): DOMRect {
  if (caches?.rects.has(el)) return caches.rects.get(el)!;
  const rect = el.getBoundingClientRect();
  caches?.rects.set(el, rect);
  return rect;
}

/** rejects CSS-concealed text commonly used for indirect prompt injection. */
function isTextConcealed(el: Element, caches?: SnapshotDomCaches): boolean {
  if (caches?.concealed.has(el)) return caches.concealed.get(el)!;
  const result = computeTextConcealed(el, caches);
  caches?.concealed.set(el, result);
  return result;
}

function computeTextConcealed(el: Element, caches?: SnapshotDomCaches): boolean {
  const style = cachedComputedStyle(el, caches);
  if (!style) return true;
  if (style.display === 'none' || style.visibility === 'hidden') return true;

  const opacity = Number.parseFloat(style.opacity);
  if (Number.isFinite(opacity) && opacity < 0.05) return true;

  if (parseCssAlpha(style.color) < 0.05) return true;
  if (
    style.color &&
    style.backgroundColor &&
    style.color === style.backgroundColor &&
    parseCssAlpha(style.backgroundColor) >= 0.9
  ) {
    return true;
  }

  const fontSize = Number.parseFloat(style.fontSize);
  if (Number.isFinite(fontSize) && fontSize < 4) return true;

  const textIndent = Number.parseFloat(style.textIndent);
  if (Number.isFinite(textIndent) && textIndent <= -999) return true;

  const clip = (style.clip ?? '').replace(/\s+/g, '');
  if (clip === 'rect(0px,0px,0px,0px)' || clip === 'rect(0,0,0,0)') return true;

  const clipPath = (style.clipPath ?? '').replace(/\s+/g, '').toLowerCase();
  if (clipPath.includes('inset(100%') || clipPath.includes('inset(50%)') || clipPath.startsWith('circle(0')) {
    return true;
  }

  const rect = cachedRect(el, caches);
  if (rect.width < 2 || rect.height < 2) return true;
  if (style.position === 'fixed') {
    if (
      rect.right < -50 ||
      rect.bottom < -50 ||
      rect.left > Math.max(window.innerWidth, 2000) + 2000
    ) {
      return true;
    }
  } else if (style.position === 'absolute') {
    // Check document-space coordinates so scrolled-above-the-fold positioned
    // cards remain readable in full-page scans while off-screen (-9999px) IDPI
    // text stays blocked.
    const win = el.ownerDocument?.defaultView ?? window;
    const docRight = rect.right + (win.scrollX || 0);
    const docBottom = rect.bottom + (win.scrollY || 0);
    const docLeft = rect.left + (win.scrollX || 0);
    if (
      docRight < -50 ||
      docBottom < -50 ||
      docLeft > Math.max(win.innerWidth, 2000) + 2000
    ) {
      return true;
    }
  }
  return false;
}

function isInsideSensitiveEditable(el: Element): boolean {
  const control = el.closest('textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"]');
  return isHtmlElement(control) && isSensitiveField(extractSafetyMeta(control));
}

/** cross-realm safe element checks (works across same-origin iframes too). */
function isHtmlElement(node: unknown): node is HTMLElement {
  if (!node || typeof node !== 'object') return false;
  const el = node as { nodeType?: number; tagName?: string; style?: unknown };
  return el.nodeType === 1 && typeof el.tagName === 'string' && typeof el.style === 'object';
}

function isInputEl(el: HTMLElement): el is HTMLInputElement {
  return el.tagName === 'INPUT';
}

function isTextAreaEl(el: HTMLElement): el is HTMLTextAreaElement {
  return el.tagName === 'TEXTAREA';
}

function isSelectEl(el: HTMLElement): el is HTMLSelectElement {
  return el.tagName === 'SELECT';
}

function isButtonEl(el: HTMLElement): el is HTMLButtonElement {
  return el.tagName === 'BUTTON';
}

function isLabelEl(node: unknown): node is HTMLLabelElement {
  return isHtmlElement(node) && node.tagName === 'LABEL';
}

function isIframeEl(node: unknown): node is HTMLIFrameElement {
  return isHtmlElement(node) && node.tagName === 'IFRAME';
}

function isQueryRoot(node: unknown): node is Document | ShadowRoot {
  if (!node || typeof node !== 'object') return false;
  const candidate = node as { querySelector?: unknown; getElementById?: unknown };
  return typeof candidate.querySelector === 'function' && typeof candidate.getElementById === 'function';
}

function safeComputedStyle(el: Element): CSSStyleDeclaration | null {
  try {
    const win = el.ownerDocument?.defaultView ?? window;
    return win.getComputedStyle(el);
  } catch {
    return null;
  }
}

function getFrameOffset(frameEl: HTMLIFrameElement | null): { x: number; y: number } {
  if (!frameEl || !frameEl.isConnected) return { x: 0, y: 0 };
  const rect = frameEl.getBoundingClientRect();
  return { x: rect.left, y: rect.top };
}

/** resolves an element from a previously captured snapshot if it is still live. */
export function resolveSnapshotElement(
  snapshotId: string,
  index: number,
): ResolvedElement | null {
  const map = snapshotRegistry.get(snapshotId);
  const stored = map?.get(index);
  if (!stored) return null;

  const element = stored.element.deref();
  if (!element || !element.isConnected) return null;

  const visual = stored.visualTarget.deref();
  const visualTarget = visual && visual.isConnected ? visual : element;
  const frameEl = stored.frameElement?.deref() ?? null;
  if (stored.frameElement && (!frameEl || !frameEl.isConnected)) return null;

  return {
    element,
    visualTarget,
    frameOffset: getFrameOffset(frameEl),
  };
}

/**
 * if a prior interaction caused a reactive UI to unmount and remount a safe
 * step-advance button (e.g. React replacing a disabled "Next" button with an
 * enabled one), re-locate the unique visible button matching that exact label.
 */
export function findRemountedStepButton(
  label: string | undefined,
  hostId = 'tabwhisker-host',
): ResolvedElement | null {
  if (!label || !isStepAdvanceLabel(label)) return null;
  const needle = label.replace(/\s+/g, ' ').trim().toLowerCase();
  if (!needle) return null;

  const matches: HTMLElement[] = [];
  const scanRoot = (root: Document | ShadowRoot, depth = 0): void => {
    if (depth > 4) return;
    const candidates = root.querySelectorAll(
      'button, [role="button"], input[type="button"], a[href]',
    );
    for (const node of candidates) {
      if (!isHtmlElement(node)) continue;
      if (isInsideHost(node, null, hostId)) continue;
      const rect = node.getBoundingClientRect();
      if (rect.width < 12 || rect.height < 12) continue;
      const text = sanitizeUntrustedText(
        isInputEl(node)
          ? node.value
          : node.innerText || node.textContent || node.getAttribute('aria-label') || '',
      )
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase();
      if (text !== needle) continue;
      if (isSensitiveField(extractSafetyMeta(node, label))) continue;
      matches.push(node);
    }
    for (const el of root.querySelectorAll('*')) {
      const sr = getAccessibleShadowRoot(el, hostId);
      if (sr) scanRoot(sr, depth + 1);
    }
  };
  scanRoot(document);

  if (matches.length !== 1) return null;
  const target = matches[0]!;
  return { element: target, visualTarget: target, frameOffset: { x: 0, y: 0 } };
}

/** viewport bounding rect in top-window client coordinates. */
export function getVisualRect(resolved: ResolvedElement): DOMRect {
  const raw = resolved.visualTarget.getBoundingClientRect();
  if (resolved.frameOffset.x === 0 && resolved.frameOffset.y === 0) return raw;
  return new DOMRect(
    raw.left + resolved.frameOffset.x,
    raw.top + resolved.frameOffset.y,
    raw.width,
    raw.height,
  );
}

/** finds the visible <label> for a native input, useful when inputs are sr-only. */
export function findAssociatedLabel(el: HTMLElement): HTMLLabelElement | null {
  if (isInputEl(el) || isTextAreaEl(el) || isSelectEl(el)) {
    if (el.labels && el.labels.length > 0) {
      return el.labels[0] ?? null;
    }
  }
  const wrapping = el.closest('label');
  if (isLabelEl(wrapping)) return wrapping;

  if (el.id) {
    const root = el.getRootNode();
    if (isQueryRoot(root)) {
      const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(el.id) : el.id;
      const found = root.querySelector(`label[for="${escaped}"]`);
      if (isLabelEl(found)) return found;
    }
  }

  // fallback for unlinked adjacent <label> siblings (common in Bootstrap/React forms).
  if (isLabelEl(el.nextElementSibling) && !el.nextElementSibling.getAttribute('for')) {
    return el.nextElementSibling;
  }
  if (isLabelEl(el.previousElementSibling) && !el.previousElementSibling.getAttribute('for')) {
    return el.previousElementSibling;
  }
  return null;
}

function readLabelledBy(el: HTMLElement): string {
  const ids = el.getAttribute('aria-labelledby');
  if (!ids) return '';
  const root = el.getRootNode();
  if (!isQueryRoot(root)) return '';
  const parts: string[] = [];
  for (const id of ids.split(/\s+/).filter(Boolean)) {
    const target = root.getElementById(id);
    if (target?.textContent) parts.push(target.textContent);
  }
  return trimText(parts.join(' '), 90);
}

/** finds the visible wrapper container for custom comboboxes (React-Select, MUI, etc.). */
function findComboboxContainer(el: HTMLElement): HTMLElement | null {
  const container = el.parentElement?.closest(
    '[class*="-control"], [class*="select__control"], [class*="combobox"], [role="combobox"]',
  );
  if (isHtmlElement(container) && container !== el && !isElementHidden(container)) {
    const rect = container.getBoundingClientRect();
    if (rect.width >= 36 && rect.height >= 20 && rect.height <= 120) return container;
  }
  return null;
}

/** reads placeholder text inside a custom combobox or a unique sibling row <label>. */
function readContextualFormLabel(el: HTMLElement, visualTarget: HTMLElement): string {
  if (visualTarget !== el) {
    const placeholderEl = visualTarget.querySelector(
      '[class*="placeholder"], [class*="Placeholder"]',
    );
    const placeholderText = trimText(placeholderEl?.textContent, 80);
    if (placeholderText) return placeholderText;
  }

  // look for a unique <label> inside the immediate form-group / row container
  // when developers omit the `for` attribute (e.g. Bootstrap rows, DemoQA).
  const row = el.closest('.form-group, .row, [class*="field-row"], [class*="form-row"], [class*="field-wrapper"]');
  if (isHtmlElement(row)) {
    const labels = [...row.querySelectorAll('label')].filter((lbl) => {
      if (!isHtmlElement(lbl)) return false;
      // ignore radio/checkbox option labels when labeling a text/combobox control.
      if (lbl.closest('.custom-radio, .custom-checkbox, .form-check')) return false;
      return !isElementHidden(lbl);
    });
    if (labels.length === 1) {
      const text = trimText(labels[0]!.textContent, 80);
      if (text) return text;
    }
  }
  return '';
}

const CHOICE_PREFIX_RE = /^\s*(?:[A-Ha-h]|[1-9])(?:[.)]|\s*[-–—:])\s+\S/;
const NOISE_SYMBOL_ONLY_RE = /^[\s×✕✖✗+−–—·•…⋯⋮≡☰]+$/;
const INTERACTIVE_DESCENDANT_SELECTOR =
  'input:not([type="hidden"]), textarea, select, button, [role="button"], [role="radio"], [role="checkbox"], [role="switch"], [role="option"], [role="tab"], [role="textbox"], [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';
const INTERACTIVE_ANCESTOR_SELECTOR =
  'button, a[href], label, input, textarea, select, [role="button"], [role="radio"], [role="checkbox"], [role="switch"], [role="option"], [role="tab"]';
const NON_CARD_TAGS = new Set([
  'HTML',
  'BODY',
  'MAIN',
  'SECTION',
  'FORM',
  'NAV',
  'HEADER',
  'FOOTER',
  'DIALOG',
  'ASIDE',
  'UL',
  'OL',
  'TABLE',
  'THEAD',
  'TBODY',
  'TR',
  'IFRAME',
  'CANVAS',
  'VIDEO',
  'AUDIO',
]);

function readAccessibleLabel(el: HTMLElement, visualTarget: HTMLElement, kind?: FieldKind): string {
  const byId = readLabelledBy(el);
  if (byId) return byId;

  const ariaLabel = trimText(el.getAttribute('aria-label'), 90);
  const role = (el.getAttribute('role') ?? '').toLowerCase();
  const isTextBearingControl =
    kind === 'button' ||
    kind === 'option' ||
    role === 'radio' ||
    role === 'checkbox' ||
    role === 'switch' ||
    role === 'option' ||
    role === 'button' ||
    role === 'tab' ||
    role === 'menuitemradio' ||
    role === 'menuitemcheckbox' ||
    el.tagName === 'BUTTON' ||
    el.tagName === 'A';

  if (isTextBearingControl) {
    const ownText =
      isInputEl(el) && el.type.toLowerCase() === 'button'
        ? trimText(el.value, 90)
        : trimText(visualTarget.innerText || visualTarget.textContent, 90);
    if (
      ariaLabel &&
      (!ownText ||
        !/[a-z0-9\p{L}\p{N}]/iu.test(ownText) ||
        ariaLabel.toLowerCase().includes(ownText.toLowerCase()))
    ) {
      return ariaLabel;
    }
    if (ownText) return ownText;
    if (ariaLabel) return ariaLabel;
    const title = trimText(el.getAttribute('title'), 80);
    if (title) return title;
    return trimText(el.getAttribute('name') || el.id, 60);
  }

  if (ariaLabel) return ariaLabel;

  const assocLabel = findAssociatedLabel(el);
  if (assocLabel) {
    const labelText = trimText(assocLabel.innerText || assocLabel.textContent, 90);
    if (labelText) return labelText;
  }

  if (isInputEl(el) || isTextAreaEl(el)) {
    const placeholder = trimText(el.placeholder, 80);
    if (placeholder) return placeholder;
  }

  const contextual = readContextualFormLabel(el, visualTarget);
  if (contextual) return contextual;

  const title = trimText(el.getAttribute('title'), 80);
  if (title) return title;

  const name = trimText(el.getAttribute('name'), 60);
  if (name) return name;

  return trimText(el.getAttribute('data-placeholder') || el.id, 60);
}

function readGroupContext(el: HTMLElement): string | undefined {
  const fieldset = el.closest('fieldset');
  if (fieldset) {
    const legend = fieldset.querySelector('legend');
    const text = trimText(legend?.textContent, 70);
    if (text) return text;
  }

  const group = el.closest('[role="radiogroup"], [role="group"], [role="listbox"]');
  if (isHtmlElement(group) && group !== el) {
    const label = readLabelledBy(group) || trimText(group.getAttribute('aria-label'), 70);
    if (label) return label;
  }

  return undefined;
}

const SECTION_HEADING_SELECTOR = 'h1, h2, h3, h4, h5, [role="heading"]';

/**
 * resolves the nearest visible semantic section heading for a control so
 * repeated labels (e.g. Shipping vs Billing Email/Street) stay unambiguous.
 */
function readSectionHeading(
  el: HTMLElement,
  hostId: string,
  group: string | undefined,
): string | undefined {
  const accept = (raw: string | undefined): string | undefined => {
    const cleaned = trimText(raw, 70);
    if (!cleaned) return undefined;
    if (group && cleaned.toLowerCase() === group.toLowerCase()) return undefined;
    return cleaned;
  };

  const findLastPrecedingHeading = (scope: ParentNode): string | undefined => {
    let last: string | undefined;
    for (const heading of scope.querySelectorAll(SECTION_HEADING_SELECTOR)) {
      if (!isHtmlElement(heading)) continue;
      if (isInsideHost(heading, null, hostId)) continue;
      if (heading.contains(el)) continue;
      const relation = heading.compareDocumentPosition(el);
      if ((relation & Node.DOCUMENT_POSITION_FOLLOWING) === 0) break;
      const headingOwner = heading.closest('section, article, form, dialog, [role="dialog"], [role="region"]');
      if (headingOwner && headingOwner !== scope && !headingOwner.contains(el)) continue;
      if (isTextConcealed(heading)) continue;
      const text = accept(heading.innerText || heading.textContent);
      if (text) last = text;
    }
    return last;
  };

  // 1. active modal dialog takes top precedence.
  const dialog = el.closest('dialog[open], [role="dialog"]');
  if (isHtmlElement(dialog) && !isInsideHost(dialog, null, hostId)) {
    const fromHeading = findLastPrecedingHeading(dialog);
    if (fromHeading) return fromHeading;
    const fromAria = accept(readLabelledBy(dialog) || dialog.getAttribute('aria-label') || undefined);
    if (fromAria) return fromAria;
  }

  // 2. semantic landmark / form / section / card container.
  const container = el.closest('section, article, [role="region"], form, main');
  if (isHtmlElement(container) && !isInsideHost(container, null, hostId)) {
    const fromHeading = findLastPrecedingHeading(container);
    if (fromHeading) return fromHeading;
    if (container.tagName !== 'MAIN') {
      const fromAria = accept(
        readLabelledBy(container) || container.getAttribute('aria-label') || undefined,
      );
      if (fromAria) return fromAria;
    }
  }

  // 3. fallback to document/shadow-root preceding heading.
  const root = el.getRootNode();
  if (isQueryRoot(root)) {
    return findLastPrecedingHeading(root);
  }
  return undefined;
}

export function extractSafetyMeta(
  el: HTMLElement,
  label?: string,
  section?: string,
): FieldSafetyInput {
  const inputType =
    isInputEl(el)
      ? el.type
      : isButtonEl(el) && el.type.toLowerCase() === 'reset'
        ? 'reset'
        : undefined;
  const byId = readLabelledBy(el);
  const aria = trimText(el.getAttribute('aria-label'), 90);
  const assoc = findAssociatedLabel(el);
  const assocText = assoc ? trimText(assoc.textContent, 90) : '';
  const resolvedLabel = [label, byId, aria, assocText].filter(Boolean).join(' ') || undefined;
  return {
    tagName: el.tagName,
    inputType,
    role: el.getAttribute('role') ?? undefined,
    autocomplete: el.getAttribute('autocomplete') ?? undefined,
    name: el.getAttribute('name') ?? undefined,
    id: el.id || undefined,
    label: resolvedLabel,
    section: section || undefined,
    group: readGroupContext(el),
    placeholder:
      isInputEl(el) || isTextAreaEl(el)
        ? el.placeholder || undefined
        : el.getAttribute('data-placeholder') ?? undefined,
    text: trimText(el.textContent, 80) || undefined,
  };
}

function isElementHidden(el: Element): boolean {
  const style = safeComputedStyle(el);
  if (!style) return true;
  if (style.display === 'none' || style.visibility === 'hidden') return true;
  if (Number.parseFloat(style.opacity) === 0) return true;
  const rect = el.getBoundingClientRect();
  return rect.width < 2 || rect.height < 2;
}

function isDisabledOrReadOnly(el: HTMLElement): boolean {
  if (isInputEl(el) || isTextAreaEl(el) || isSelectEl(el) || isButtonEl(el)) {
    if (el.disabled) return true;
  }
  if (isInputEl(el) || isTextAreaEl(el)) {
    if (el.readOnly) return true;
  }
  if (el.getAttribute('aria-disabled') === 'true') return true;
  if (el.getAttribute('aria-readonly') === 'true') return true;
  return false;
}

function classifyField(el: HTMLElement): FieldKind | null {
  const tag = el.tagName.toLowerCase();
  const role = (el.getAttribute('role') ?? '').toLowerCase();

  // code editors first so they are recognised as structured code targets.
  if (
    el.classList.contains('cm-content') ||
    el.classList.contains('ace_text-input') ||
    (tag === 'textarea' && el.closest('.monaco-editor') !== null)
  ) {
    return 'code-editor';
  }

  if (tag === 'textarea') return 'textarea';
  if (tag === 'select') return 'select';

  if (tag === 'input') {
    const type = (el as HTMLInputElement).type.toLowerCase();
    if (type === 'radio') return 'radio';
    if (type === 'checkbox') return 'checkbox';
    if (type === 'range') return 'range';
    if (type === 'time') return 'time';
    if (
      type === 'date' ||
      type === 'datetime-local' ||
      type === 'month' ||
      type === 'week'
    ) {
      return 'date';
    }
    if (type === 'button') return 'button';
    if (
      type === 'submit' ||
      type === 'reset' ||
      type === 'file' ||
      type === 'hidden' ||
      type === 'image' ||
      type === 'password'
    ) {
      return null;
    }
    if (
      role === 'combobox' ||
      el.getAttribute('aria-haspopup') === 'listbox' ||
      el.id.startsWith('react-select-') ||
      (el.getAttribute('aria-autocomplete') === 'list' &&
        el.closest('[class*="select"], [class*="combobox"], [class*="autocomplete"]') !== null)
    ) {
      return 'combobox';
    }
    return 'text';
  }

  const contentEditable = el.getAttribute('contenteditable');
  if (
    contentEditable === '' ||
    contentEditable === 'true' ||
    contentEditable === 'plaintext-only'
  ) {
    // skip nested editable children when an ancestor is already contenteditable.
    if (el.parentElement?.isContentEditable) return null;
    return 'contenteditable';
  }

  if (role === 'textbox') return 'contenteditable';
  if (role === 'radio' || role === 'menuitemradio') return 'radio';
  if (role === 'checkbox' || role === 'menuitemcheckbox') return 'checkbox';
  if (role === 'switch') return 'switch';
  if (role === 'combobox') return 'combobox';
  if (role === 'option' || role === 'tab') return 'option';
  if (role === 'slider') return 'range';

  if (tag === 'button') {
    if (el.hasAttribute('aria-pressed') || el.hasAttribute('aria-selected')) return 'option';
    return 'button';
  }

  if (role === 'button') {
    if (el.querySelector(INTERACTIVE_DESCENDANT_SELECTOR)) return null;
    if (el.hasAttribute('aria-pressed') || el.hasAttribute('aria-selected')) return 'option';
    return 'button';
  }

  if (tag === 'a') {
    const text = trimText(el.innerText || el.textContent || el.getAttribute('aria-label'), 60);
    if (isStepAdvanceLabel(text)) return 'button';
    return null;
  }

  // focusable / onclick custom choice cards (e.g. <div tabindex="0">A. Option</div>).
  if (!NON_CARD_TAGS.has(el.tagName)) {
    if (el.querySelector(INTERACTIVE_DESCENDANT_SELECTOR)) return null;
    const hasInteractiveHint =
      el.hasAttribute('onclick') ||
      el.hasAttribute('aria-pressed') ||
      el.hasAttribute('aria-selected') ||
      el.hasAttribute('aria-checked') ||
      el.hasAttribute('data-selected') ||
      el.hasAttribute('data-option') ||
      el.hasAttribute('data-choice') ||
      el.hasAttribute('data-answer');
    const isPointer = hasInteractiveHint || safeComputedStyle(el)?.cursor === 'pointer';
    if (!isPointer) return null;
    const text = trimText(el.innerText || el.textContent || el.getAttribute('aria-label'), 120);
    if (!text) return null;
    return isStepAdvanceLabel(text) ? 'button' : 'option';
  }

  return null;
}

function looksLikeChoiceButton(el: HTMLElement, label: string): boolean {
  if (isStepAdvanceLabel(label)) return false;
  if (el.hasAttribute('aria-pressed') || el.hasAttribute('aria-selected')) return true;
  if (CHOICE_PREFIX_RE.test(label)) return true;
  if (el.closest('[role="listbox"], [role="radiogroup"], [role="tablist"]')) return true;

  // a stack or grid of sibling buttons with non-nav labels (common in quizzes and polls).
  const parent = el.parentElement;
  if (!parent) return false;
  let siblingCount = 0;
  for (const child of parent.children) {
    if (child === el || !isHtmlElement(child)) continue;
    if (child.tagName !== el.tagName && child.getAttribute('role') !== el.getAttribute('role')) continue;
    if (isElementHidden(child)) continue;
    const siblingLabel = trimText(child.innerText || child.textContent || child.getAttribute('aria-label'), 80);
    if (!siblingLabel || NOISE_SYMBOL_ONLY_RE.test(siblingLabel)) continue;
    if (isStepAdvanceLabel(siblingLabel)) return false;
    siblingCount += 1;
    if (siblingCount >= 2) return true;
  }
  return false;
}

function computeCandidatePriority(el: HTMLElement, kind: FieldKind, label: string): number {
  if (kind !== 'button') return 0;
  if (isStepAdvanceLabel(label)) return 0;
  const inChrome =
    el.closest('header, nav, aside, [role="banner"], [role="navigation"]') !== null &&
    el.closest('main, [role="dialog"], [aria-modal="true"]') === null;
  return inChrome ? 2 : 1;
}

const CANDIDATE_SELECTOR = [
  'input',
  'textarea',
  'select',
  'button',
  'a[href]',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
  '[role="radio"]',
  '[role="checkbox"]',
  '[role="menuitemradio"]',
  '[role="menuitemcheckbox"]',
  '[role="switch"]',
  '[role="combobox"]',
  '[role="option"]',
  '[role="tab"]',
  '[role="button"]',
  '[role="slider"]',
  '[tabindex="0"]',
  '[onclick]',
  '.cm-content',
  '.ace_text-input',
].join(', ');

interface CollectedCandidate {
  element: HTMLElement;
  visualTarget: HTMLElement;
  frameElement: HTMLIFrameElement | null;
  kind: FieldKind;
  inputType?: string;
  autocomplete?: string;
  label: string;
  section?: string;
  group?: string;
  value?: string;
  checked?: boolean;
  disabled?: boolean;
  options?: SnapshotOption[];
  rect: DOMRect;
  inViewport: boolean;
  priority: number;
}

// (uses module-level activeSnapshotHostEl declared at top of file)

function isClipHiddenStyle(style: CSSStyleDeclaration): boolean {
  const clip = (style.clip ?? '').replace(/\s+/g, '');
  if (clip === 'rect(0px,0px,0px,0px)' || clip === 'rect(0,0,0,0)') return true;
  const clipPath = (style.clipPath ?? '').replace(/\s+/g, '').toLowerCase();
  if (
    clipPath.includes('inset(100%') ||
    clipPath.includes('inset(50%') ||
    clipPath.startsWith('circle(0')
  ) {
    return true;
  }
  return false;
}

function collectOwnLabelElements(el: HTMLElement): Set<Element> {
  const labels = new Set<Element>();
  const assoc = findAssociatedLabel(el);
  if (assoc) labels.add(assoc);
  const enclosing = el.closest('label');
  if (enclosing) labels.add(enclosing);
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const doc = el.ownerDocument;
    for (const id of labelledBy.split(/\s+/)) {
      if (!id) continue;
      const node = doc.getElementById(id);
      if (node) labels.add(node);
    }
  }
  return labels;
}

/**
 * Checks whether a text/textarea field is truly visible and uncovered on the page.
 * Ignores our own floating window ONLY by exact element reference (`hostEl`), never
 * by `id="tabwhisker-host"`, and ignores the field's own `<label>` / `aria-labelledby`.
 * Normal fields further down a scrollable page stay allowed.
 */
export function isElementVisiblyFillableDom(
  el: HTMLElement,
  hostEl: Element | null = null,
): boolean {
  const doc = el.ownerDocument;
  const win = doc.defaultView ?? window;
  const ownStyle = win.getComputedStyle(el);
  if (!ownStyle) return false;

  let minOpacity = 1;
  let clipHidden = false;
  let hasHiddenAttr = false;
  let cursor: Element | null = el;
  while (cursor) {
    if (cursor.hasAttribute('hidden')) {
      hasHiddenAttr = true;
      break;
    }
    const cs = cursor === el ? ownStyle : win.getComputedStyle(cursor);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') {
      return false;
    }
    const op = Number.parseFloat(cs.opacity);
    if (Number.isFinite(op)) {
      minOpacity = Math.min(minOpacity, op);
    }
    if (isClipHiddenStyle(cs)) {
      clipHidden = true;
      break;
    }
    cursor = cursor.parentElement;
  }

  const rect = el.getBoundingClientRect();
  const scrollX = win.scrollX || doc.documentElement.scrollLeft || 0;
  const scrollY = win.scrollY || doc.documentElement.scrollTop || 0;
  const documentWidth = Math.max(
    doc.documentElement.scrollWidth || 0,
    doc.body?.scrollWidth || 0,
  );
  const documentHeight = Math.max(
    doc.documentElement.scrollHeight || 0,
    doc.body?.scrollHeight || 0,
  );
  const viewportWidth = Math.max(1, win.innerWidth);
  const viewportHeight = Math.max(1, win.innerHeight);

  let coveredByOtherElement = false;
  const inViewport =
    rect.bottom > 0 &&
    rect.top < viewportHeight &&
    rect.right > 0 &&
    rect.left < viewportWidth;

  if (inViewport && rect.width >= 2 && rect.height >= 2 && !hasHiddenAttr && !clipHidden && minOpacity >= 0.05) {
    const cx = Math.max(0, Math.min(viewportWidth - 1, rect.left + rect.width / 2));
    const cy = Math.max(0, Math.min(viewportHeight - 1, rect.top + rect.height / 2));
    const rootNode = el.getRootNode();
    const hitFn =
      rootNode instanceof ShadowRoot && typeof rootNode.elementsFromPoint === 'function'
        ? (x: number, y: number) => rootNode.elementsFromPoint(x, y)
        : typeof doc.elementsFromPoint === 'function'
          ? (x: number, y: number) => doc.elementsFromPoint(x, y)
          : null;
    if (hitFn) {
      const ownLabels = collectOwnLabelElements(el);
      const hits = hitFn(cx, cy);
      for (const hit of hits) {
        // Ignore our own window/cat/bubble strictly by element reference, never by id.
        if (hostEl && (hit === hostEl || hostEl.contains(hit))) continue;
        // Check the field itself BEFORE own-label containment (since <label><input></label>
        // wraps the input inside its own label element).
        if (hit === el || el.contains(hit)) {
          coveredByOtherElement = false;
          break;
        }
        // Ignore the field's own label when drawn inside or over the field.
        let isOwnLabel = ownLabels.has(hit);
        if (!isOwnLabel) {
          for (const lbl of ownLabels) {
            if (lbl.contains(hit)) {
              isOwnLabel = true;
              break;
            }
          }
        }
        if (isOwnLabel) continue;
        coveredByOtherElement = true;
        break;
      }
    }
  }

  return isFieldVisiblyFillable({
    hasHiddenAttr,
    display: ownStyle.display,
    visibility: ownStyle.visibility,
    opacity: minOpacity,
    rect: {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    },
    scrollX,
    scrollY,
    documentWidth,
    documentHeight,
    viewportWidth,
    viewportHeight,
    clipHidden,
    coveredByOtherElement,
  });
}

function isReasonableControlSize(
  kind: FieldKind,
  rawRect: DOMRect,
  viewport: { width: number; height: number },
): boolean {
  if (kind !== 'button' && kind !== 'option') return true;
  if (rawRect.width < 12 || rawRect.height < 12) return false;
  const maxCardHeight = Math.max(260, viewport.height * 0.45);
  if (rawRect.height > maxCardHeight) return false;
  if (rawRect.width > viewport.width * 0.92 && rawRect.height > 180) return false;
  return true;
}

function tryAddCandidate(
  node: HTMLElement,
  initialKind: FieldKind,
  hostId: string,
  frameElement: HTMLIFrameElement | null,
  frameOffset: { x: number; y: number },
  viewport: { width: number; height: number },
  scope: AutofillScope,
  seen: Set<HTMLElement>,
  seenVisuals: Set<HTMLElement>,
  out: CollectedCandidate[],
): void {
  if (seen.has(node) || seenVisuals.has(node)) return;
  if (isInsideHost(node, activeSnapshotHostEl, hostId)) return;

  const disabled = isDisabledOrReadOnly(node);
  let kind: FieldKind = initialKind;

  let visualTarget: HTMLElement = node;
  if (kind === 'combobox') {
    const comboBox = findComboboxContainer(node);
    if (comboBox) visualTarget = comboBox;
  }

  if (kind === 'text' || kind === 'textarea') {
    const isSameOriginTop = frameElement === null;
    if (!isElementVisiblyFillableDom(node, isSameOriginTop ? activeSnapshotHostEl : null)) {
      return;
    }
  } else if (isElementHidden(visualTarget)) {
    // visually hidden native radios/checkboxes (sr-only) are common in modern
    // UI libraries — fall back to their visible <label>, or editor container.
    if (kind === 'radio' || kind === 'checkbox') {
      const labelEl = findAssociatedLabel(node);
      if (!labelEl || isElementHidden(labelEl)) return;
      visualTarget = labelEl;
    } else if (kind === 'code-editor') {
      const container = node.closest('.monaco-editor, .ace_editor, .cm-editor');
      if (!isHtmlElement(container) || isElementHidden(container)) return;
      visualTarget = container;
    } else if (kind === 'combobox' || kind === 'select') {
      const comboBox = findComboboxContainer(node);
      if (!comboBox || isElementHidden(comboBox)) return;
      visualTarget = comboBox;
    } else {
      return;
    }
  }

  const rawRect = visualTarget.getBoundingClientRect();
  if (!isReasonableControlSize(kind, rawRect, viewport)) return;

  const topRect = new DOMRect(
    rawRect.left + frameOffset.x,
    rawRect.top + frameOffset.y,
    rawRect.width,
    rawRect.height,
  );

  const margin = 40;
  const inViewport = !(
    topRect.bottom < -margin ||
    topRect.top > viewport.height + margin ||
    topRect.right < -margin ||
    topRect.left > viewport.width + margin
  );

  const label = readAccessibleLabel(node, visualTarget, kind);

  // refine plain choice buttons (e.g. A./B./C./D. or sibling answer buttons) into 'option'.
  if (kind === 'button' && !disabled && looksLikeChoiceButton(node, label)) {
    kind = 'option';
  }

  // keep off-screen primary form/quiz/step controls (e.g. forms below a banner ad
  // or slightly scrolled) at lower priority, while skipping off-screen chrome noise.
  if (!inViewport && kind === 'button' && !isStepAdvanceLabel(label)) {
    return;
  }

  // allow currently-disabled step-advance buttons (e.g. "Next" / "Suivant" that
  // unlocks right after selecting an answer); skip all other disabled controls.
  if (disabled) {
    if (kind !== 'button' || !isStepAdvanceLabel(label)) return;
  }

  // skip unlabeled or pure decorative icon-only buttons/options.
  if (kind === 'button' || kind === 'option') {
    if (!label.trim() || NOISE_SYMBOL_ONLY_RE.test(label)) return;
  }

  const group = readGroupContext(node);
  const section = readSectionHeading(node, hostId, group);
  if (isSensitiveField(extractSafetyMeta(node, label, section))) return;

  seen.add(node);
  seenVisuals.add(visualTarget);

  let value: string | undefined;
  let checked: boolean | undefined;
  let options: SnapshotOption[] | undefined;

  if (isInputEl(node)) {
    if (kind === 'radio' || kind === 'checkbox') {
      checked = node.checked;
    } else if (kind !== 'button') {
      value = trimText(node.value, 120);
    }
  } else if (isTextAreaEl(node)) {
    value = trimText(node.value, 120);
  } else if (isSelectEl(node)) {
    value = trimText(node.value, 80);
    options = [...node.options].slice(0, MAX_SNAPSHOT_OPTIONS).map((opt) => ({
      value: trimText(opt.value, 60),
      label: trimText(opt.textContent, 60),
    }));
  } else if (kind === 'radio' || kind === 'checkbox' || kind === 'switch') {
    checked = node.getAttribute('aria-checked') === 'true';
  } else if (kind === 'option') {
    if (node.hasAttribute('aria-selected') || node.hasAttribute('aria-pressed')) {
      checked =
        node.getAttribute('aria-selected') === 'true' ||
        node.getAttribute('aria-pressed') === 'true';
    }
  } else if (kind === 'contenteditable' || kind === 'code-editor') {
    value = trimText(node.innerText || node.textContent, 120);
  }

  const basePriority = computeCandidatePriority(node, kind, label);
  const inputType = isInputEl(node) ? node.type.toLowerCase() : undefined;
  const autocomplete = node.getAttribute('autocomplete') ?? undefined;
  out.push({
    element: node,
    visualTarget,
    frameElement,
    kind,
    ...(inputType ? { inputType } : {}),
    ...(autocomplete ? { autocomplete } : {}),
    label,
    ...(section ? { section } : {}),
    group,
    value,
    checked,
    ...(disabled ? { disabled: true } : {}),
    options,
    rect: topRect,
    inViewport,
    priority: scope === 'page' || inViewport ? basePriority : basePriority + 3,
  });
}

const MAX_POINTER_CARD_PROBES = 350;
const MAX_POINTER_CARD_PROBES_PAGE = 1200;

/**
 * discovers React/Tailwind-style clickable choice cards rendered as plain
 * <div> or <li> elements with `cursor: pointer` and no semantic <button>/role.
 */
function collectPointerChoiceCards(
  root: Document | ShadowRoot,
  hostId: string,
  frameElement: HTMLIFrameElement | null,
  frameOffset: { x: number; y: number },
  viewport: { width: number; height: number },
  scope: AutofillScope,
  seen: Set<HTMLElement>,
  seenVisuals: Set<HTMLElement>,
  out: CollectedCandidate[],
  caches?: SnapshotDomCaches,
): void {
  const nodes = root.querySelectorAll('div, li');
  const maxProbes = scope === 'page' ? MAX_POINTER_CARD_PROBES_PAGE : MAX_POINTER_CARD_PROBES;
  let probes = 0;

  for (const node of nodes) {
    if (probes >= maxProbes) break;
    if (!isHtmlElement(node)) continue;
    if (seen.has(node) || seenVisuals.has(node)) continue;
    if (isInsideHost(node, activeSnapshotHostEl, hostId)) continue;
    if (node.childElementCount > 12) continue;

    // fast text length filter before triggering style or layout work.
    const rawText = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (rawText.length < 1 || rawText.length > 220) continue;
    if (NOISE_SYMBOL_ONLY_RE.test(rawText)) continue;

    // never double-index an element inside or wrapping another interactive control.
    if (node.closest(INTERACTIVE_ANCESTOR_SELECTOR)) continue;
    if (node.querySelector(INTERACTIVE_DESCENDANT_SELECTOR)) continue;

    probes += 1;
    const style = cachedComputedStyle(node, caches);
    if (!style || style.cursor !== 'pointer') continue;

    // `cursor: pointer` inherits in CSS — keep only the outermost clickable card.
    const parent = node.parentElement;
    if (parent && cachedComputedStyle(parent, caches)?.cursor === 'pointer') continue;

    const isStep = isStepAdvanceLabel(rawText);
    const isPrefixedChoice = CHOICE_PREFIX_RE.test(rawText);

    let hasPointerSibling = false;
    if (!isStep && !isPrefixedChoice && parent) {
      for (const sibling of parent.children) {
        if (sibling === node || !isHtmlElement(sibling)) continue;
        if (sibling.tagName !== node.tagName) continue;
        const sibText = (sibling.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (!sibText || sibText.length > 220) continue;
        if (cachedComputedStyle(sibling, caches)?.cursor === 'pointer') {
          hasPointerSibling = true;
          break;
        }
      }
    }

    if (!isStep && !isPrefixedChoice && !hasPointerSibling) continue;

    const rect = cachedRect(node, caches);
    if (rect.width < 32 || rect.height < 22 || rect.height > 180) continue;

    tryAddCandidate(
      node,
      isStep ? 'button' : 'option',
      hostId,
      frameElement,
      frameOffset,
      viewport,
      scope,
      seen,
      seenVisuals,
      out,
    );
  }
}

function collectFromRoot(
  root: Document | ShadowRoot,
  hostId: string,
  frameElement: HTMLIFrameElement | null,
  viewport: { width: number; height: number },
  scope: AutofillScope,
  seen: Set<HTMLElement>,
  seenVisuals: Set<HTMLElement>,
  out: CollectedCandidate[],
  depth = 0,
  discoveredShadows?: Set<ShadowRoot>,
  caches?: SnapshotDomCaches,
): void {
  if (depth > 4) return;
  const frameOffset = getFrameOffset(frameElement);

  const nodes = root.querySelectorAll(CANDIDATE_SELECTOR);
  for (const node of nodes) {
    if (!isHtmlElement(node)) continue;
    if (seen.has(node) || seenVisuals.has(node)) continue;
    if (isInsideHost(node, activeSnapshotHostEl, hostId)) continue;

    const kind = classifyField(node);
    if (!kind) continue;

    // avoid capturing a generic tabindex/onclick wrapper nested inside an already-captured button/control.
    if (
      (kind === 'button' || kind === 'option') &&
      node.tagName !== 'BUTTON' &&
      node.parentElement?.closest('button, [role="button"], [role="option"], [role="tab"]')
    ) {
      continue;
    }

    tryAddCandidate(
      node,
      kind,
      hostId,
      frameElement,
      frameOffset,
      viewport,
      scope,
      seen,
      seenVisuals,
      out,
    );
  }

  // second pass: discover plain <div>/<li> clickable choice cards (cursor: pointer).
  collectPointerChoiceCards(
    root,
    hostId,
    frameElement,
    frameOffset,
    viewport,
    scope,
    seen,
    seenVisuals,
    out,
    caches,
  );

  // walk into open & closed shadow roots and same-origin iframes (recording discovered shadow roots for reuse).
  const all = root.querySelectorAll('*');
  for (const el of all) {
    if (el.id === hostId) continue;
    const shadow = getAccessibleShadowRoot(el, hostId);
    if (shadow) {
      discoveredShadows?.add(shadow);
      collectFromRoot(
        shadow,
        hostId,
        frameElement,
        viewport,
        scope,
        seen,
        seenVisuals,
        out,
        depth + 1,
        discoveredShadows,
        caches,
      );
    }
    if (isIframeEl(el) && el.id !== hostId) {
      try {
        const childWin = el.contentWindow as (Window & { __tabwhiskerInjected?: boolean }) | null;
        // if content.js is already active in this same-origin iframe, the
        // background multi-frame aggregator queries it directly by frameId.
        if (childWin?.__tabwhiskerInjected) continue;
        const childDoc = el.contentDocument;
        if (childDoc && !isElementHidden(el)) {
          collectFromRoot(
            childDoc,
            hostId,
            el,
            viewport,
            scope,
            seen,
            seenVisuals,
            out,
            depth + 1,
            discoveredShadows,
            caches,
          );
        }
      } catch {
        // cross-origin iframe — handled via multi-frame content script orchestration.
      }
    }
  }
}

const MAX_PAGE_TEXT_CHARS = 3200;
const MAX_PAGE_TEXT_CHARS_PAGE = 14_000;
const SKIP_TEXT_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'IFRAME']);

/**
 * extracts visible page prose:
 * - `viewport` scope prioritizes text actually intersecting the current screen
 *   so scrolling down a long QCM/form sends the exact visible question(s).
 * - `page` scope collects across the entire scrollable page up to 14,000 chars.
 * reuses per-snapshot WeakMap style/rect/concealed caches and pre-discovered
 * shadow roots so large SPAs avoid redundant layout thrashing and DOM sweeps.
 */
function extractVisiblePageText(
  hostId: string,
  activeModal: HTMLElement | null,
  scope: AutofillScope,
  viewport: { width: number; height: number },
  caches: SnapshotDomCaches,
  discoveredShadows?: Set<ShadowRoot>,
): string {
  const root = document.body ?? document.documentElement;
  if (!root) return '';
  const maxChars = scope === 'page' ? MAX_PAGE_TEXT_CHARS_PAGE : MAX_PAGE_TEXT_CHARS;
  const chunks: string[] = [];
  const visitedNodes = new Set<Node>();
  let length = 0;

  const isInViewportEl = (el: Element): boolean => {
    const r = cachedRect(el, caches);
    return (
      r.bottom >= -60 &&
      r.top <= viewport.height + 60 &&
      r.right >= -60 &&
      r.left <= viewport.width + 60
    );
  };

  const collectTextFrom = (
    container: Node,
    skipChrome: boolean,
    viewportOnly: boolean,
    depth = 0,
  ): void => {
    if (depth > 4 || length >= maxChars) return;
    const ownerDoc = container.ownerDocument ?? document;
    const walker = ownerDoc.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (visitedNodes.has(node)) return NodeFilter.FILTER_SKIP;
        const raw = node.nodeValue;
        if (!raw || !raw.trim()) return NodeFilter.FILTER_SKIP;
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (isInsideHost(parent, activeSnapshotHostEl, hostId)) return NodeFilter.FILTER_REJECT;
        if (SKIP_TEXT_TAGS.has(parent.tagName.toUpperCase())) return NodeFilter.FILTER_REJECT;
        if (parent.closest('script, style, noscript, template, svg, [aria-hidden="true"]')) {
          return NodeFilter.FILTER_REJECT;
        }
        if (
          skipChrome &&
          parent.closest('nav, header, footer, aside, [role="navigation"], [role="banner"], [role="contentinfo"]') &&
          !parent.closest('main, form, dialog, [role="dialog"], [role="main"]')
        ) {
          return NodeFilter.FILTER_REJECT;
        }
        if (isTextConcealed(parent, caches) || isInsideSensitiveEditable(parent)) {
          return NodeFilter.FILTER_REJECT;
        }
        if (viewportOnly && !isInViewportEl(parent)) return NodeFilter.FILTER_SKIP;
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    let current: Node | null;
    while ((current = walker.nextNode()) !== null && length < maxChars) {
      visitedNodes.add(current);
      const piece = sanitizeUntrustedText(current.nodeValue ?? '').replace(/\s+/g, ' ').trim();
      if (!piece) continue;
      chunks.push(piece);
      length += piece.length + 1;
    }

    if (length >= maxChars) return;
    if (discoveredShadows) {
      for (const shadow of discoveredShadows) {
        if (length >= maxChars) break;
        if (container === root || (shadow.host && container.contains(shadow.host))) {
          collectTextFrom(shadow, skipChrome, viewportOnly, depth + 1);
        }
      }
      return;
    }
    if ('querySelectorAll' in container && typeof (container as Element).querySelectorAll === 'function') {
      const els = (container as Element | ShadowRoot).querySelectorAll('*');
      let scanned = 0;
      for (const el of els) {
        if (length >= maxChars || (scanned += 1) > 6000) break;
        if (el.id === hostId) continue;
        const shadow = getAccessibleShadowRoot(el, hostId);
        if (shadow) collectTextFrom(shadow, skipChrome, viewportOnly, depth + 1);
      }
    }
  };

  if (activeModal) collectTextFrom(activeModal, false, false);

  if (scope === 'viewport') {
    // Pass 1: text actually visible on screen right where the user scrolled.
    collectTextFrom(root, true, true);
    if (length < 220) {
      collectTextFrom(root, false, true);
    }
    // Fallback if viewport had very little text (e.g. only inputs inside a tall form):
    if (length < 120) {
      const primary = document.querySelector('main, [role="main"], form');
      if (primary) collectTextFrom(primary, true, false);
    }
  } else {
    // Full-page mode: collect entire scrollable primary content, then remaining body prose.
    const primary = document.querySelector('main, [role="main"]') ?? document.querySelector('form');
    if (primary && length < maxChars) {
      collectTextFrom(primary, true, false);
    }
    if (length < maxChars) {
      collectTextFrom(root, true, false);
    }
    if (length < 160) {
      collectTextFrom(root, false, false);
    }
  }

  const joined = chunks.join(' ').trim();
  if (joined.length <= maxChars) return joined;
  return `${joined.slice(0, maxChars - 1).trimEnd()}…`;
}

export function captureDomSnapshot(
  hostOrId: Element | string = 'tabwhisker-host',
  scope: AutofillScope = 'viewport',
): DomSnapshot {
  const hostEl = typeof hostOrId === 'string' ? null : hostOrId;
  const hostId = typeof hostOrId === 'string' ? hostOrId : hostOrId.id || 'tabwhisker-host';
  const prevHostEl = activeSnapshotHostEl;
  activeSnapshotHostEl = hostEl;
  try {
  const viewport = {
    width: Math.max(1, window.innerWidth),
    height: Math.max(1, window.innerHeight),
  };

  const candidates: CollectedCandidate[] = [];
  const seen = new Set<HTMLElement>();
  const seenVisuals = new Set<HTMLElement>();
  const domCaches = createDomCaches();
  const discoveredShadows = new Set<ShadowRoot>();
  collectFromRoot(
    document,
    hostId,
    null,
    viewport,
    scope,
    seen,
    seenVisuals,
    candidates,
    0,
    discoveredShadows,
    domCaches,
  );

  // if an active top-layer modal (<dialog open> or aria-modal dialog) is shown,
  // strongly prioritize controls inside it so background controls behind the
  // backdrop never crowd out or confuse the active dialog.
  const activeModal = findActiveModalContainer(hostId);
  if (activeModal) {
    const isInsideModal = (el: HTMLElement): boolean => {
      if (activeModal.contains(el)) return true;
      let root = el.getRootNode();
      while (root && 'host' in root && root.host instanceof Element) {
        if (activeModal.contains(root.host)) return true;
        root = root.host.getRootNode();
      }
      return false;
    };
    const hasModalControls = candidates.some((c) => isInsideModal(c.element));
    if (hasModalControls) {
      for (const candidate of candidates) {
        if (isInsideModal(candidate.element)) candidate.priority -= 2;
        else candidate.priority += 4;
      }
    }
  }

  // Scope filtering:
  // - `viewport`: keep ONLY controls currently visible in the user's viewport
  //   (gracefully falling back to controls just below the fold if zero primary
  //   controls are visible in the viewport, e.g. under a large top banner ad).
  // - `page`: keep ALL visible (non-hidden) controls across the full scrollable page.
  let scopedCandidates = candidates;
  if (scope === 'viewport') {
    const visibleNow = candidates.filter((c) => c.inViewport);
    const hasPrimaryVisible = visibleNow.some((c) => c.kind !== 'button' || isStepAdvanceLabel(c.label));
    if (hasPrimaryVisible) {
      scopedCandidates = visibleNow;
    } else {
      const nearBelow = candidates.filter(
        (c) => c.inViewport || (c.rect.top >= -40 && c.rect.top <= viewport.height * 2),
      );
      if (nearBelow.length > 0) scopedCandidates = nearBelow;
    }
  }

  const maxFields = scope === 'page' ? MAX_SNAPSHOT_FIELDS_PAGE : MAX_SNAPSHOT_FIELDS;
  const truncated = scopedCandidates.length > maxFields;
  // if trimming is required, keep modal controls, form inputs, choice options,
  // and step buttons ahead of outer nav/header chrome buttons.
  let kept = scopedCandidates;
  if (truncated) {
    kept = [...scopedCandidates]
      .sort((a, b) => {
        if (a.priority !== b.priority) return a.priority - b.priority;
        const rowDiff = Math.round(a.rect.top / 16) - Math.round(b.rect.top / 16);
        if (rowDiff !== 0) return rowDiff;
        return a.rect.left - b.rect.left;
      })
      .slice(0, maxFields);
  }

  // keep active-modal controls listed ahead of background controls, and use
  // visual reading order within each layer.
  kept.sort((a, b) => {
    const aModal = a.priority < 0 ? 0 : 1;
    const bModal = b.priority < 0 ? 0 : 1;
    if (aModal !== bModal) return aModal - bModal;
    const rowDiff = Math.round(a.rect.top / 16) - Math.round(b.rect.top / 16);
    if (rowDiff !== 0) return rowDiff;
    return a.rect.left - b.rect.left;
  });

  const snapshotId = `snap-${Date.now().toString(36)}-${(snapshotCounter += 1)}`;
  const elementMap = new Map<number, StoredTarget>();

  const toNorm = (value: number, axis: number) =>
    Math.max(0, Math.min(1000, Math.round((value / axis) * 1000)));

  const fields: SnapshotField[] = kept.map((item, offset) => {
    const index = offset + 1;
    elementMap.set(index, {
      element: new WeakRef(item.element),
      visualTarget: new WeakRef(item.visualTarget),
      frameElement: item.frameElement ? new WeakRef(item.frameElement) : null,
    });

    const field: SnapshotField = {
      index,
      kind: item.kind,
      label: item.label,
      rect: {
        x: toNorm(item.rect.left, viewport.width),
        y: toNorm(item.rect.top, viewport.height),
        w: toNorm(item.rect.width, viewport.width),
        h: toNorm(item.rect.height, viewport.height),
      },
    };
    if (item.inputType) field.inputType = item.inputType;
    if (item.autocomplete) field.autocomplete = item.autocomplete;
    if (item.section) field.section = item.section;
    if (item.group) field.group = item.group;
    if (typeof item.value === 'string' && item.value.length > 0) field.value = item.value;
    if (typeof item.checked === 'boolean') field.checked = item.checked;
    if (item.disabled === true) field.disabled = true;
    if (item.options?.length) field.options = item.options;
    return field;
  });

  snapshotRegistry.set(snapshotId, elementMap);
  while (snapshotRegistry.size > MAX_RETAINED_SNAPSHOTS) {
    const oldest = snapshotRegistry.keys().next().value;
    if (oldest) snapshotRegistry.delete(oldest);
    else break;
  }

  const pageText = extractVisiblePageText(
    hostId,
    activeModal,
    scope,
    viewport,
    domCaches,
    discoveredShadows,
  );

  const hasCaptchaFrame = Boolean(
    document.querySelector(
      'iframe[src*="recaptcha" i], iframe[src*="hcaptcha" i], iframe[src*="challenges.cloudflare.com" i], iframe[src*="arkoselabs" i], iframe[src*="funcaptcha" i], .g-recaptcha, .h-captcha, .cf-turnstile, [data-sitekey][class*="captcha" i]',
    ),
  );
  const hasVisiblePasswordInput = [...document.querySelectorAll('input[type="password"]')].some(
    (el) => isHtmlElement(el) && !isElementHidden(el),
  );
  const hasSafeNonButtonField = fields.some((f) => f.kind !== 'button');
  const hasPasswordOnlyForm = hasVisiblePasswordInput && !hasSafeNonButtonField;
  const collectCardFieldFlag = (root: Document | ShadowRoot, depth = 0): boolean => {
    if (depth > 4) return false;
    for (const node of root.querySelectorAll('input, textarea')) {
      if (!isHtmlElement(node)) continue;
      if (hostEl && (node === hostEl || hostEl.contains(node))) continue;
      if (!isInputEl(node) && !isTextAreaEl(node)) continue;
      if (isElementHidden(node)) continue;
      const isTA = isTextAreaEl(node);
      const inputType = isInputEl(node) ? node.type.toLowerCase() : undefined;
      if (
        isInputEl(node) &&
        inputType &&
        ['hidden', 'submit', 'button', 'reset', 'image', 'checkbox', 'radio', 'file', 'password'].includes(inputType)
      ) {
        continue;
      }
      const label = readAccessibleLabel(node, node, isTA ? 'textarea' : 'text');
      const autocomplete = node.getAttribute('autocomplete') ?? undefined;
      if (
        isCardLikeField({
          autocomplete,
          label,
          name: node.name || undefined,
          id: node.id || undefined,
          placeholder: node.placeholder || undefined,
        })
      ) {
        return true;
      }
    }
    for (const el of root.querySelectorAll('*')) {
      if (hostEl && (el === hostEl || hostEl.contains(el))) continue;
      const sr = getAccessibleShadowRoot(el, hostId);
      if (sr && collectCardFieldFlag(sr, depth + 1)) return true;
      if (isIframeEl(el)) {
        try {
          if (el.contentDocument && collectCardFieldFlag(el.contentDocument, depth + 1)) return true;
        } catch {
          // cross-origin iframe handled separately via frame-merge
        }
      }
    }
    return false;
  };
  const hasCardFieldInForm = collectCardFieldFlag(document, 0);

  const pageCategory = classifyPageCategory({
    url: location.href,
    title: document.title || '',
    pageText,
    fields,
  });

  return {
    snapshotId,
    url: location.href,
    title: document.title || '',
    viewport,
    scope,
    fields,
    truncated,
    pageCategory,
    ...(hasCardFieldInForm ? { hasCardFieldInForm: true } : {}),
    ...(hasCaptchaFrame ? { hasCaptchaFrame: true } : {}),
    ...(hasPasswordOnlyForm ? { hasPasswordOnlyForm: true } : {}),
    ...(pageText ? { pageText } : {}),
  };
  } finally {
    activeSnapshotHostEl = prevHostEl;
  }
}

function serializeVisibleTable(
  table: HTMLTableElement,
  hostId: string,
  caches?: SnapshotDomCaches,
): string {
  if (isInsideHost(table, null, hostId)) return '';
  if (isTextConcealed(table, caches)) return '';
  const rows: string[][] = [];
  for (const tr of table.querySelectorAll('tr')) {
    if (tr.closest('table') !== table) continue;
    if (isTextConcealed(tr, caches)) continue;
    const cells: string[] = [];
    for (const cell of tr.querySelectorAll('th, td')) {
      if (cell.closest('tr') !== tr) continue;
      if (isTextConcealed(cell, caches)) continue;
      const text = sanitizeUntrustedText(cell.textContent ?? '')
        .replace(/\|/g, '/')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120);
      cells.push(text);
    }
    if (cells.some(Boolean)) rows.push(cells);
    if (rows.length >= 60) break;
  }
  if (rows.length < 2) return '';
  const cols = Math.max(...rows.map((r) => r.length));
  if (cols < 2) return '';
  const padRow = (r: string[]) =>
    `| ${Array.from({ length: cols }, (_, i) => r[i] ?? '').join(' | ')} |`;
  const sep = `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`;
  return [padRow(rows[0]!), sep, ...rows.slice(1).map(padRow)].join('\n');
}

/**
 * extracts rich, IDPI-sanitized readable text + Markdown tables from the active
 * page (including open & closed shadow roots) for `@tab` multi-tab context and
 * structured `extract` (Markdown / JSON / CSV) workflows.
 */
export function extractStructuredPageContext(
  hostId = 'tabwhisker-host',
  maxChars = 6000,
): string {
  const root = document.body ?? document.documentElement;
  if (!root) return '';

  const domCaches = createDomCaches();
  const discoveredShadows = new Set<ShadowRoot>();
  const tableBlocks: string[] = [];
  const tableSet = new Set<HTMLTableElement>();
  const scanTables = (container: ParentNode, depth = 0): void => {
    if (depth > 3) return;
    if (tableBlocks.length < 6) {
      for (const node of container.querySelectorAll('table')) {
        const table = node as HTMLTableElement;
        if (tableSet.has(table)) continue;
        tableSet.add(table);
        const md = serializeVisibleTable(table, hostId, domCaches);
        if (md) tableBlocks.push(md);
        if (tableBlocks.length >= 6) break;
      }
    }
    let scanned = 0;
    for (const el of container.querySelectorAll('*')) {
      if ((scanned += 1) > 6000) break;
      if (el.id === hostId) continue;
      const sr = getAccessibleShadowRoot(el, hostId);
      if (sr) {
        discoveredShadows.add(sr);
        scanTables(sr, depth + 1);
      }
    }
  };
  scanTables(root);

  const chunks: string[] = [];
  let length = 0;
  const textBudget = Math.max(1200, maxChars - tableBlocks.reduce((n, b) => n + b.length + 2, 0));

  const collectText = (container: Node, depth = 0): void => {
    if (depth > 4 || length >= textBudget) return;
    const ownerDoc = container.ownerDocument ?? document;
    const walker = ownerDoc.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const raw = node.nodeValue;
        if (!raw || !raw.trim()) return NodeFilter.FILTER_SKIP;
        const parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        if (isInsideHost(parent, activeSnapshotHostEl, hostId)) return NodeFilter.FILTER_REJECT;
        if (SKIP_TEXT_TAGS.has(parent.tagName.toUpperCase())) return NodeFilter.FILTER_REJECT;
        if (parent.closest('script, style, noscript, template, svg, [aria-hidden="true"]')) {
          return NodeFilter.FILTER_REJECT;
        }
        const closestTable = parent.closest('table');
        if (closestTable && tableSet.has(closestTable as HTMLTableElement)) {
          return NodeFilter.FILTER_REJECT;
        }
        if (isTextConcealed(parent, domCaches) || isInsideSensitiveEditable(parent)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    let current: Node | null;
    while ((current = walker.nextNode()) !== null && length < textBudget) {
      const piece = sanitizeUntrustedText(current.nodeValue ?? '').replace(/\s+/g, ' ').trim();
      if (!piece) continue;
      chunks.push(piece);
      length += piece.length + 1;
    }
    if (length >= textBudget || container !== root) return;
    for (const sr of discoveredShadows) {
      if (length >= textBudget) break;
      collectText(sr, depth + 1);
    }
  };
  collectText(root);

  const parts: string[] = [];
  const prose = chunks.join(' ').trim();
  if (prose) parts.push(prose);
  if (tableBlocks.length) parts.push(...tableBlocks);

  const combined = parts.join('\n\n').trim();
  if (combined.length <= maxChars) return combined;
  return `${combined.slice(0, maxChars - 1).trimEnd()}…`;
}

export interface SingleMemoryFieldMeta {
  kind: 'text' | 'textarea';
  inputType?: string;
  autocomplete?: string;
  label: string;
  name?: string;
  id?: string;
  placeholder?: string;
  section?: string;
  group?: string;
  value: string;
  hasSiblingFirstName: boolean;
  hasSiblingFirstOrFullNameInSection: boolean;
  hasSiblingFirstOrFullNameInGroup: boolean;
  hasCardFieldInForm: boolean;
  hasPersonFieldInForm: boolean;
}

/** walks element and ancestors collecting computed background colors (for grey-text readability). */
export function collectAncestorBgColors(
  el: HTMLElement,
  includeSelf = true,
): (string | undefined)[] {
  const win = el.ownerDocument?.defaultView ?? window;
  const out: (string | undefined)[] = [];
  let cursor: HTMLElement | null = includeSelf ? el : el.parentElement;
  let depth = 0;
  while (cursor && depth < 16) {
    try {
      out.push(win.getComputedStyle(cursor).backgroundColor);
    } catch {
      // ignore
    }
    cursor = cursor.parentElement;
    depth += 1;
  }
  return out;
}

function collectScopeFormFields(
  el: HTMLElement,
  hostEl: Element | null,
  hostId = 'tabwhisker-host',
): FormFieldSummary[] {
  const scopeRoot =
    (isInputEl(el) || isTextAreaEl(el) ? el.form : null) ??
    el.closest('form, fieldset, section, article, dialog, [role="dialog"]') ??
    el.ownerDocument;
  const nodes = scopeRoot.querySelectorAll('input, textarea');
  const out: FormFieldSummary[] = [];
  for (const node of nodes) {
    if (!isHtmlElement(node)) continue;
    if (hostEl && (node === hostEl || hostEl.contains(node))) continue;
    if (!isInputEl(node) && !isTextAreaEl(node)) continue;
    if (isDisabledOrReadOnly(node)) continue;
    const isTA = isTextAreaEl(node);
    const inputType = isInputEl(node) ? node.type.toLowerCase() : undefined;
    if (
      isInputEl(node) &&
      inputType &&
      ['hidden', 'submit', 'button', 'reset', 'image', 'checkbox', 'radio', 'file'].includes(inputType)
    ) {
      continue;
    }
    const group = readGroupContext(node);
    const section = readSectionHeading(node, hostId, group);
    const label = readAccessibleLabel(node, node, isTA ? 'textarea' : 'text');
    const autocomplete = node.getAttribute('autocomplete') ?? undefined;
    out.push({
      kind: isTA ? 'textarea' : 'text',
      ...(inputType ? { inputType } : {}),
      ...(autocomplete ? { autocomplete } : {}),
      label,
      ...(node.name ? { name: node.name } : {}),
      ...(node.id ? { id: node.id } : {}),
      ...(node.placeholder ? { placeholder: node.placeholder } : {}),
      ...(section ? { section } : {}),
      ...(group ? { group } : {}),
    });
  }
  return out;
}

/** checks ALL fields of the enclosing form (no cap, element-ref host exclusion) for payment card fields. */
export function hasCardFieldInScope(
  el: HTMLElement,
  hostEl: Element | null,
  hostId = 'tabwhisker-host',
): boolean {
  const fields = collectScopeFormFields(el, hostEl, hostId);
  return fields.some((f) => isCardLikeField(f));
}

/** checks whether the current frame contains any payment card field (zero memory/text reads). */
export function hasCardFieldInDocument(
  hostEl: Element | null,
  hostId = 'tabwhisker-host',
): boolean {
  const scan = (root: Document | ShadowRoot, depth = 0): boolean => {
    if (depth > 3) return false;
    for (const node of root.querySelectorAll('input, textarea')) {
      if (!isHtmlElement(node)) continue;
      if (isInsideHost(node, hostEl, hostId)) continue;
      if (!isInputEl(node) && !isTextAreaEl(node)) continue;
      if (isDisabledOrReadOnly(node)) continue;
      const inputType = isInputEl(node) ? node.type.toLowerCase() : undefined;
      if (
        isInputEl(node) &&
        inputType &&
        ['hidden', 'submit', 'button', 'reset', 'image', 'checkbox', 'radio', 'file'].includes(inputType)
      ) {
        continue;
      }
      const label = readAccessibleLabel(node, node, isTextAreaEl(node) ? 'textarea' : 'text');
      const autocomplete = node.getAttribute('autocomplete') ?? undefined;
      if (
        isCardLikeField({
          ...(autocomplete ? { autocomplete } : {}),
          label,
          ...(node.name ? { name: node.name } : {}),
          ...(node.id ? { id: node.id } : {}),
          ...(node.placeholder ? { placeholder: node.placeholder } : {}),
        })
      ) {
        return true;
      }
    }
    for (const child of root.querySelectorAll('*')) {
      if (isInsideHost(child, hostEl, hostId)) continue;
      const sr = getAccessibleShadowRoot(child, hostId);
      if (sr && scan(sr, depth + 1)) return true;
    }
    return false;
  };
  return scan(document);
}

/** returns the live section heading around `el` for just-before-write safety re-checks. */
export function readFieldSectionHeading(
  el: HTMLElement,
  hostId = 'tabwhisker-host',
): string | undefined {
  return readSectionHeading(el, hostId, readGroupContext(el));
}

/** inspects the field's enclosing `<form>` (or closest section) for card & known-person fields. */
export function inspectFormFlags(
  el: HTMLElement,
  hostId = 'tabwhisker-host',
  hostEl: Element | null = null,
): { hasCardFieldInForm: boolean; hasPersonFieldInForm: boolean } {
  const fields = collectScopeFormFields(el, hostEl, hostId);
  return {
    hasCardFieldInForm: fields.some((f) => isCardLikeField(f)),
    hasPersonFieldInForm: hasKnownPersonField(fields),
  };
}

/**
 * Lazy single-field metadata reader for cat `focusin` — never runs a full-page
 * snapshot scan. Uses the exact same `computeFormMatchContext` helper as the
 * `fill` button (including `el` itself) so cat and `fill` always agree.
 */
export function extractSingleFieldForMemory(
  el: HTMLElement,
  hostId = 'tabwhisker-host',
  hostEl: Element | null = null,
): SingleMemoryFieldMeta | null {
  const isTA = isTextAreaEl(el);
  const isInp = isInputEl(el);
  if (!isTA && !isInp) return null;
  const inputType = isInp ? el.type.toLowerCase() : undefined;
  if (isInp && inputType && !['text', 'email', 'tel', 'url'].includes(inputType)) return null;
  if (isDisabledOrReadOnly(el)) return null;

  const group = readGroupContext(el);
  const section = readSectionHeading(el, hostId, group);
  const label = readAccessibleLabel(el, el, isTA ? 'textarea' : 'text');
  const autocomplete = el.getAttribute('autocomplete') ?? undefined;
  const value = el.value;
  const targetSummary: FormFieldSummary = {
    kind: isTA ? 'textarea' : 'text',
    ...(inputType ? { inputType } : {}),
    ...(autocomplete ? { autocomplete } : {}),
    label,
    ...(el.name ? { name: el.name } : {}),
    ...(el.id ? { id: el.id } : {}),
    ...(el.placeholder ? { placeholder: el.placeholder } : {}),
    ...(section ? { section } : {}),
    ...(group ? { group } : {}),
  };

  const formFields = collectScopeFormFields(el, hostEl, hostId);
  const ctx = computeFormMatchContext(targetSummary, formFields);
  const hasPersonFieldInForm = hasKnownPersonField(formFields);

  return {
    kind: isTA ? 'textarea' : 'text',
    ...(inputType ? { inputType } : {}),
    ...(autocomplete ? { autocomplete } : {}),
    label,
    ...(el.name ? { name: el.name } : {}),
    ...(el.id ? { id: el.id } : {}),
    ...(el.placeholder ? { placeholder: el.placeholder } : {}),
    ...(section ? { section } : {}),
    ...(group ? { group } : {}),
    value,
    hasSiblingFirstName: ctx.hasSiblingFirstName === true,
    hasSiblingFirstOrFullNameInSection: ctx.hasSiblingFirstOrFullNameInSection === true,
    hasSiblingFirstOrFullNameInGroup: ctx.hasSiblingFirstOrFullNameInGroup === true,
    hasCardFieldInForm: ctx.hasCardFieldInForm === true,
    hasPersonFieldInForm,
  };
}
