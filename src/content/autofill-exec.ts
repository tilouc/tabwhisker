// executes validated autofill actions against live DOM elements using
// framework-safe native setters and realistic pointer/input event sequences,
// with full 1-click Undo restoration.

import {
  isSensitiveField,
  type AutofillAction,
  type AutofillActionOutcome,
  type AutofillPlan,
  type AutofillResult,
  type AutofillVerification,
  type UndoResult,
} from '~/shared/autofill';
import {
  extractSafetyMeta,
  findAssociatedLabel,
  findRemountedStepButton,
  getAccessibleShadowRoot,
  hasCardFieldInScope,
  isElementVisiblyFillableDom,
  readFieldSectionHeading,
  resolveSnapshotElement,
  type ResolvedElement,
} from './snapshot';

export interface UndoRecord {
  element: WeakRef<HTMLElement>;
  visualTarget: WeakRef<HTMLElement>;
  kind: 'input-value' | 'select' | 'checked' | 'contenteditable' | 'click';
  prevValue?: string;
  prevChecked?: boolean;
  prevGroupRadio?: WeakRef<HTMLInputElement>;
  prevText?: string;
}

export function commitUndoRecords(records: UndoRecord[]): string | undefined {
  if (!records.some((record) => record.kind !== 'click')) return undefined;
  const applyId = `apply-${Date.now().toString(36)}-${(applyCounter += 1)}`;
  undoHistory.set(applyId, records);
  while (undoHistory.size > MAX_UNDO_STACK) {
    const oldest = undoHistory.keys().next().value;
    if (oldest) undoHistory.delete(oldest);
    else break;
  }
  return applyId;
}

/** captures undo state and applies one action immediately without creating a separate undo batch. */
export async function executeOneUndoableAction(
  resolved: ResolvedElement,
  action: AutofillAction,
  hostEl: Element | null = null,
): Promise<{ applied: boolean; undo: UndoRecord | null }> {
  const hostId = hostEl?.id || 'tabwhisker-host';
  const liveSection = readFieldSectionHeading(resolved.element, hostId);
  if (isSensitiveField(extractSafetyMeta(resolved.element, action.label, liveSection))) {
    return { applied: false, undo: null };
  }
  if (
    action.op === 'fill' &&
    (resolved.element instanceof HTMLInputElement || resolved.element instanceof HTMLTextAreaElement)
  ) {
    if (hasCardFieldInScope(resolved.element, hostEl, hostId)) {
      return { applied: false, undo: null };
    }
    if (!isElementVisiblyFillableDom(resolved.element, hostEl)) {
      return { applied: false, undo: null };
    }
  }
  const undo = captureUndo(resolved, action);
  let applied = false;
  try {
    switch (action.op) {
      case 'fill':
        applied = isComboboxInput(resolved.element)
          ? await applyComboboxSelectDom(resolved, action.value ?? '')
          : applyFillDom(resolved.element, action.value ?? '');
        break;
      case 'select':
        applied = applySelectDom(resolved.element, action.value ?? '');
        break;
      case 'check':
        applied = applyCheckDom(resolved, true);
        break;
      case 'uncheck':
        applied = applyCheckDom(resolved, false);
        break;
      case 'combobox-select':
        applied = await applyComboboxSelectDom(resolved, action.value ?? '');
        break;
      default:
        applied = false;
        break;
    }
  } catch {
    applied = false;
  }
  return { applied, undo: applied ? undo : null };
}

/** synchronous fill helper used by pagehide/visibilitychange flush during confirm-all waves. */
export function executeOneUndoableFillSync(
  resolved: ResolvedElement,
  action: AutofillAction,
  hostEl: Element | null = null,
): { applied: boolean; undo: UndoRecord | null } {
  const hostId = hostEl?.id || 'tabwhisker-host';
  const liveSection = readFieldSectionHeading(resolved.element, hostId);
  if (isSensitiveField(extractSafetyMeta(resolved.element, action.label, liveSection))) {
    return { applied: false, undo: null };
  }
  if (
    action.op === 'fill' &&
    (resolved.element instanceof HTMLInputElement || resolved.element instanceof HTMLTextAreaElement)
  ) {
    if (hasCardFieldInScope(resolved.element, hostEl, hostId)) {
      return { applied: false, undo: null };
    }
    if (!isElementVisiblyFillableDom(resolved.element, hostEl)) {
      return { applied: false, undo: null };
    }
  }
  const undo = captureUndo(resolved, action);
  let applied = false;
  try {
    switch (action.op) {
      case 'fill':
        applied = applyFillDom(resolved.element, action.value ?? '');
        break;
      case 'select':
        applied = applySelectDom(resolved.element, action.value ?? '');
        break;
      case 'check':
        applied = applyCheckDom(resolved, true);
        break;
      case 'uncheck':
        applied = applyCheckDom(resolved, false);
        break;
      default:
        applied = false;
        break;
    }
  } catch {
    applied = false;
  }
  return { applied, undo: applied ? undo : null };
}

const MAX_UNDO_STACK = 5;
const undoHistory = new Map<string, UndoRecord[]>();
let applyCounter = 0;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function isInputEl(el: Element): el is HTMLInputElement {
  return el.tagName === 'INPUT';
}

function isTextAreaEl(el: Element): el is HTMLTextAreaElement {
  return el.tagName === 'TEXTAREA';
}

function isSelectEl(el: Element): el is HTMLSelectElement {
  return el.tagName === 'SELECT';
}

function isButtonEl(el: Element): el is HTMLButtonElement {
  return el.tagName === 'BUTTON';
}

function isComboboxInput(el: HTMLElement): boolean {
  if (!isInputEl(el)) return false;
  const role = (el.getAttribute('role') ?? '').toLowerCase();
  return (
    role === 'combobox' ||
    el.getAttribute('aria-haspopup') === 'listbox' ||
    el.id.startsWith('react-select-') ||
    (el.getAttribute('aria-autocomplete') === 'list' &&
      el.closest('[class*="select"], [class*="combobox"], [class*="autocomplete"]') !== null)
  );
}

function isControlDisabled(el: HTMLElement): boolean {
  if (isButtonEl(el) || isInputEl(el) || isSelectEl(el) || isTextAreaEl(el)) {
    if (el.disabled) return true;
  }
  return el.getAttribute('aria-disabled') === 'true';
}

async function waitUntilEnabled(el: HTMLElement, maxWaitMs = 900): Promise<boolean> {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() <= deadline) {
    if (!el.isConnected) return false;
    if (!isControlDisabled(el)) return true;
    await delay(50);
  }
  return el.isConnected && !isControlDisabled(el);
}

function setNativeValue(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
): void {
  const win = el.ownerDocument?.defaultView ?? window;
  const proto = isTextAreaEl(el)
    ? win.HTMLTextAreaElement.prototype
    : isSelectEl(el)
      ? win.HTMLSelectElement.prototype
      : win.HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  if (descriptor?.set) {
    descriptor.set.call(el, value);
  } else {
    el.value = value;
  }
}

function setNativeChecked(el: HTMLInputElement, checked: boolean): void {
  const win = el.ownerDocument?.defaultView ?? window;
  const descriptor = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'checked');
  if (descriptor?.set) {
    descriptor.set.call(el, checked);
  } else {
    el.checked = checked;
  }
}

function dispatchInputSequence(el: HTMLElement, value: string): void {
  const win = el.ownerDocument.defaultView ?? window;
  try {
    el.dispatchEvent(
      new win.InputEvent('input', {
        bubbles: true,
        composed: true,
        data: value,
        inputType: 'insertReplacementText',
      }),
    );
  } catch {
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  }
  el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
}

function dispatchClickSequence(target: HTMLElement): void {
  const rect = target.getBoundingClientRect();
  const clientX = rect.left + rect.width / 2;
  const clientY = rect.top + rect.height / 2;
  const win = target.ownerDocument.defaultView ?? window;
  const mouseInit: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: win,
    clientX,
    clientY,
    button: 0,
    buttons: 1,
  };

  try {
    target.dispatchEvent(
      new win.PointerEvent('pointerdown', { ...mouseInit, pointerId: 1, isPrimary: true }),
    );
  } catch {
    // environments without PointerEvent constructor fall through cleanly.
  }
  target.dispatchEvent(new win.MouseEvent('mousedown', mouseInit));
  target.focus({ preventScroll: true });
  try {
    target.dispatchEvent(
      new win.PointerEvent('pointerup', { ...mouseInit, buttons: 0, pointerId: 1, isPrimary: true }),
    );
  } catch {
    // ignore
  }
  target.dispatchEvent(new win.MouseEvent('mouseup', { ...mouseInit, buttons: 0 }));
  target.click();
}

function captureUndo(resolved: ResolvedElement, action: AutofillAction): UndoRecord {
  const el = resolved.element;
  const base = {
    element: new WeakRef(el),
    visualTarget: new WeakRef(resolved.visualTarget),
  };

  if (isSelectEl(el)) {
    return { ...base, kind: 'select', prevValue: el.value };
  }
  if (isInputEl(el) && (el.type === 'radio' || el.type === 'checkbox')) {
    let prevGroupRadio: WeakRef<HTMLInputElement> | undefined;
    if (el.type === 'radio' && el.name && !el.checked) {
      const rootNode = el.getRootNode();
      const root: Document | ShadowRoot =
        rootNode && 'querySelectorAll' in rootNode
          ? (rootNode as Document | ShadowRoot)
          : el.ownerDocument;
      const radios = root.querySelectorAll('input[type="radio"]');
      for (const candidate of radios) {
        if (
          isInputEl(candidate) &&
          candidate !== el &&
          candidate.name === el.name &&
          candidate.form === el.form &&
          candidate.checked
        ) {
          prevGroupRadio = new WeakRef(candidate);
          break;
        }
      }
    }
    return {
      ...base,
      kind: 'checked',
      prevChecked: el.checked,
      ...(prevGroupRadio ? { prevGroupRadio } : {}),
    };
  }
  if (isInputEl(el) || isTextAreaEl(el)) {
    return { ...base, kind: 'input-value', prevValue: el.value };
  }
  const role = (el.getAttribute('role') ?? '').toLowerCase();
  if (role === 'radio' || role === 'checkbox' || role === 'switch') {
    return { ...base, kind: 'checked', prevChecked: el.getAttribute('aria-checked') === 'true' };
  }
  if (el.isContentEditable || action.op === 'fill') {
    return { ...base, kind: 'contenteditable', prevText: el.innerText || el.textContent || '' };
  }
  return { ...base, kind: 'click' };
}

function applyFillDom(el: HTMLElement, value: string): boolean {
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  el.focus({ preventScroll: true });

  if (isInputEl(el) || isTextAreaEl(el)) {
    const win = el.ownerDocument.defaultView ?? window;
    try {
      el.dispatchEvent(
        new win.InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          composed: true,
          data: value,
          inputType: 'insertReplacementText',
        }),
      );
    } catch {
      // ignore if InputEvent constructor rejects custom init
    }

    setNativeValue(el, value);
    dispatchInputSequence(el, value);
    el.blur();

    // verify post-write state (allow trimmed/numeric formatting tolerance).
    if (el.value === value) return true;
    if (isInputEl(el) && el.type === 'number') {
      return Number(el.value) === Number(value);
    }
    return el.value.trim() === value.trim();
  }

  if (el.isContentEditable || el.getAttribute('role') === 'textbox') {
    const doc = el.ownerDocument;
    const win = doc.defaultView ?? window;
    const target = value.trim();
    const matchesTarget = (): boolean => {
      const current = (el.innerText || el.textContent || '').trim();
      if (target === '') return current === '';
      if (!current) return false;
      return current.includes(target) || target.includes(current);
    };

    const selectAll = (): void => {
      const selection = doc.getSelection();
      if (!selection) return;
      const range = doc.createRange();
      range.selectNodeContents(el);
      selection.removeAllRanges();
      selection.addRange(range);
    };

    selectAll();
    let inserted = false;
    try {
      inserted = doc.execCommand('insertText', false, value);
    } catch {
      inserted = false;
    }

    // ProseMirror / TipTap / Lexical / Slate editors often ignore execCommand
    // but natively process a ClipboardEvent('paste') with a DataTransfer payload.
    if ((!inserted || !matchesTarget()) && target !== '') {
      try {
        if (typeof win.ClipboardEvent === 'function' && typeof win.DataTransfer === 'function') {
          selectAll();
          const dt = new win.DataTransfer();
          dt.setData('text/plain', value);
          const pasteEvent = new win.ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            composed: true,
            clipboardData: dt,
          });
          el.dispatchEvent(pasteEvent);
          if (matchesTarget()) inserted = true;
        }
      } catch {
        // fall through to textContent fallback below
      }
    }

    if (!inserted || !matchesTarget()) {
      el.textContent = value;
      dispatchInputSequence(el, value);
    } else {
      el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    }

    return matchesTarget();
  }

  return false;
}

function applySelectDom(el: HTMLElement, value: string): boolean {
  if (!isSelectEl(el)) return false;
  const needle = value.trim().toLowerCase();
  const options = [...el.options];
  const match =
    options.find((opt) => opt.value === value) ??
    options.find((opt) => opt.value.trim().toLowerCase() === needle) ??
    options.find((opt) => (opt.textContent ?? '').trim().toLowerCase() === needle) ??
    options.find((opt) => (opt.textContent ?? '').trim().toLowerCase().includes(needle));

  if (!match) return false;
  el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  el.focus({ preventScroll: true });
  setNativeValue(el, match.value);
  dispatchInputSequence(el, match.value);
  el.blur();
  return el.value === match.value;
}

function readCheckedState(el: HTMLElement): boolean | null {
  if (isInputEl(el) && (el.type === 'radio' || el.type === 'checkbox')) {
    return el.checked;
  }
  const ariaChecked = el.getAttribute('aria-checked');
  if (ariaChecked === 'true') return true;
  if (ariaChecked === 'false') return false;
  const ariaPressed = el.getAttribute('aria-pressed');
  if (ariaPressed === 'true') return true;
  if (ariaPressed === 'false') return false;
  return null;
}

function applyCheckDom(resolved: ResolvedElement, wantChecked: boolean): boolean {
  const { element, visualTarget } = resolved;
  const before = readCheckedState(element);
  if (before === wantChecked) return true;

  visualTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  dispatchClickSequence(visualTarget);

  const afterClick = readCheckedState(element);
  if (afterClick === wantChecked) return true;

  if (isInputEl(element) && (element.type === 'radio' || element.type === 'checkbox')) {
    setNativeChecked(element, wantChecked);
    dispatchInputSequence(element, String(wantChecked));
    return element.checked === wantChecked;
  }

  return afterClick !== before;
}

function findComboboxOptionMatch(
  doc: Document,
  needle: string,
  exclude: HTMLElement,
): HTMLElement | null {
  const selector =
    '[role="option"], [role="menuitem"], [id*="-option-"], [class*="-option"], [class*="select__option"], [role="listbox"] li, :popover-open li, :popover-open button, li, button';
  let exactMatch: HTMLElement | null = null;
  let partialMatch: HTMLElement | null = null;

  const scan = (root: Document | ShadowRoot, depth = 0): void => {
    if (depth > 4 || exactMatch) return;
    let nodes: NodeListOf<Element>;
    try {
      nodes = root.querySelectorAll(selector);
    } catch {
      nodes = root.querySelectorAll(
        '[role="option"], [role="menuitem"], [id*="-option-"], [class*="-option"], [class*="select__option"], [role="listbox"] li, li, button',
      );
    }
    for (const node of nodes) {
      if (node.nodeType !== 1) continue;
      const el = node as HTMLElement;
      // cheap text pre-filter BEFORE triggering layout via getBoundingClientRect()
      const text = (el.textContent ?? '').trim().toLowerCase();
      if (!text || !text.includes(needle)) continue;
      if (el === exclude || exclude.contains(el)) continue;
      if (el.closest('#tabwhisker-host')) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) continue;
      if (text === needle) {
        exactMatch = el;
        return;
      }
      if (!partialMatch) partialMatch = el;
    }
    for (const el of root.querySelectorAll('*')) {
      if (exactMatch) return;
      const sr = getAccessibleShadowRoot(el);
      if (sr) scan(sr, depth + 1);
    }
  };
  scan(doc);

  return exactMatch ?? partialMatch;
}

/** adaptive short-poll for async combobox popovers (resolves in ~25ms instead of fixed 140-180ms sleeps). */
async function waitForComboboxOption(
  doc: Document,
  needle: string,
  exclude: HTMLElement,
  maxWaitMs: number,
): Promise<HTMLElement | null> {
  const stepMs = 25;
  const deadline = Date.now() + maxWaitMs;
  for (;;) {
    const match = findComboboxOptionMatch(doc, needle, exclude);
    if (match) return match;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return null;
    await delay(Math.min(stepMs, remaining));
  }
}

async function applyComboboxSelectDom(resolved: ResolvedElement, value: string): Promise<boolean> {
  const { element, visualTarget } = resolved;
  const needle = value.trim().toLowerCase();
  if (!needle) return false;

  visualTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  dispatchClickSequence(visualTarget);
  await delay(25);

  const doc = element.ownerDocument;
  let match = await waitForComboboxOption(doc, needle, visualTarget, 115);
  if (match) {
    dispatchClickSequence(match);
    return true;
  }

  // searchable / typeahead comboboxes (React-Select, MUI Autocomplete, Subjects inputs):
  // type the query into the inner <input> so filtered menu options appear.
  const inputEl = isInputEl(element)
    ? element
    : (visualTarget.querySelector('input:not([type="hidden"])') as HTMLInputElement | null);
  if (inputEl && isInputEl(inputEl)) {
    inputEl.focus({ preventScroll: true });
    setNativeValue(inputEl, value);
    dispatchInputSequence(inputEl, value);
    await delay(30);

    match = await waitForComboboxOption(doc, needle, visualTarget, 150);
    if (match) {
      dispatchClickSequence(match);
      return true;
    }

    const win = doc.defaultView ?? window;
    inputEl.dispatchEvent(
      new win.KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }),
    );
    inputEl.dispatchEvent(
      new win.KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }),
    );
    return true;
  }

  return false;
}

const VERIFY_ERROR_SELECTOR = [
  '[role="alert"]',
  '[aria-live="assertive"]',
  '.invalid-feedback',
  '.error-message',
  '.field-error',
  '[data-error="true"]',
  '[class*="error-text"]',
  '[class*="helper-error"]',
].join(', ');

const VERIFY_CONTROL_SELECTOR = [
  'input:not([type="hidden"]):not([type="password"]):not([type="file"]):not([type="submit"]):not([type="reset"]):not([type="image"])',
  'textarea',
  'select',
  '[role="combobox"]',
  '[role="textbox"]',
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[role="radio"]',
  '[role="checkbox"]',
  '[role="switch"]',
].join(', ');

function isVisibleForVerify(el: HTMLElement): boolean {
  const win = el.ownerDocument?.defaultView ?? window;
  const style = win.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return false;
  if (Number.parseFloat(style.opacity) === 0) return false;
  const rect = el.getBoundingClientRect();
  return rect.width >= 4 && rect.height >= 4;
}

function isControlVisibleForVerify(el: HTMLElement): boolean {
  if (isVisibleForVerify(el)) return true;
  if (isComboboxInput(el)) {
    const combo = el.parentElement?.closest(
      '[class*="-control"], [class*="select__control"], [class*="combobox"], [role="combobox"]',
    );
    if (combo && combo.nodeType === 1 && isVisibleForVerify(combo as HTMLElement)) return true;
  }
  if (isInputEl(el) && (el.type === 'radio' || el.type === 'checkbox')) {
    const lbl = findAssociatedLabel(el);
    if (lbl && isVisibleForVerify(lbl)) return true;
  }
  return false;
}

function labelForVerifiedControl(el: HTMLElement): string {
  const aria = (el.getAttribute('aria-label') ?? '').replace(/\s+/g, ' ').trim();
  if (aria) return aria.slice(0, 48);
  const assoc = findAssociatedLabel(el);
  if (assoc) {
    const txt = (assoc.innerText || assoc.textContent || '').replace(/\s+/g, ' ').trim();
    if (txt) return txt.slice(0, 48);
  }
  if (isInputEl(el) || isTextAreaEl(el)) {
    const ph = el.placeholder.trim();
    if (ph) return ph.slice(0, 48);
  }
  if (isComboboxInput(el)) {
    const combo = el.parentElement?.closest(
      '[class*="-control"], [class*="select__control"], [class*="combobox"], [role="combobox"]',
    );
    const ph = combo?.querySelector('[class*="placeholder"], [class*="Placeholder"]')?.textContent?.trim();
    if (ph) return ph.slice(0, 48);
  }
  return (el.getAttribute('name') || el.id || el.tagName.toLowerCase()).slice(0, 48);
}

/**
 * collects both visible validation errors and enabled interactive controls in ONE
 * shadow-root traversal instead of running 2 separate full-DOM `querySelectorAll('*')`
 * sweeps before and after every apply.
 */
function collectVerificationSnapshot(hostId = 'tabwhisker-host'): {
  errors: Set<string>;
  controls: Map<HTMLElement, string>;
} {
  const errors = new Set<string>();
  const controls = new Map<HTMLElement, string>();
  const addText = (raw: string | null | undefined) => {
    const cleaned = (raw ?? '').replace(/\s+/g, ' ').trim();
    if (cleaned.length >= 3 && cleaned.length <= 160) errors.add(cleaned);
  };

  const scan = (root: Document | ShadowRoot, depth = 0): void => {
    if (depth > 3) return;
    for (const node of root.querySelectorAll(VERIFY_ERROR_SELECTOR)) {
      if (node.nodeType !== 1) continue;
      const el = node as HTMLElement;
      if (el.id === hostId || el.closest(`#${hostId}`)) continue;
      if (!isVisibleForVerify(el)) continue;
      addText(el.innerText || el.textContent);
    }
    for (const invalid of root.querySelectorAll('[aria-invalid="true"]')) {
      if (invalid.nodeType !== 1) continue;
      const el = invalid as HTMLElement;
      if (el.id === hostId || el.closest(`#${hostId}`)) continue;
      const refIds = `${el.getAttribute('aria-errormessage') ?? ''} ${el.getAttribute('aria-describedby') ?? ''}`
        .split(/\s+/)
        .filter(Boolean);
      let linked = false;
      for (const id of refIds) {
        const target = root.getElementById(id);
        if (target && target.nodeType === 1 && isVisibleForVerify(target as HTMLElement)) {
          addText((target as HTMLElement).innerText || target.textContent);
          linked = true;
        }
      }
      if (!linked && (isInputEl(el) || isTextAreaEl(el) || isSelectEl(el)) && el.validationMessage) {
        addText(`${labelForVerifiedControl(el)}: ${el.validationMessage}`);
      }
    }
    for (const node of root.querySelectorAll(VERIFY_CONTROL_SELECTOR)) {
      if (node.nodeType !== 1) continue;
      const el = node as HTMLElement;
      if (el.id === hostId || el.closest(`#${hostId}`)) continue;
      if (isControlDisabled(el)) continue;
      if ((isInputEl(el) || isTextAreaEl(el)) && el.readOnly) continue;
      if (!isControlVisibleForVerify(el)) continue;
      controls.set(el, labelForVerifiedControl(el));
    }
    for (const child of root.querySelectorAll('*')) {
      const sr = getAccessibleShadowRoot(child, hostId);
      if (sr) scan(sr, depth + 1);
    }
  };

  try {
    scan(document);
  } catch {
    // ignore verification scan errors on exotic documents
  }
  return { errors, controls };
}

function waitForDomSettle(idleMs = 45, maxWaitMs = 180, hostId = 'tabwhisker-host'): Promise<void> {
  if (typeof MutationObserver !== 'function') return delay(idleMs);
  const root = document.body ?? document.documentElement;
  if (!root) return delay(idleMs);

  return new Promise<void>((resolve) => {
    let settled = false;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (idleTimer !== null) clearTimeout(idleTimer);
      clearTimeout(maxTimer);
      observer.disconnect();
      resolve();
    };
    const bumpIdle = () => {
      if (idleTimer !== null) clearTimeout(idleTimer);
      idleTimer = setTimeout(finish, idleMs);
    };

    const observer = new MutationObserver((records) => {
      for (const rec of records) {
        const target = rec.target;
        if (target.nodeType === 1) {
          const el = target as Element;
          if (el.id === hostId || el.closest(`#${hostId}`)) continue;
        }
        bumpIdle();
        return;
      }
    });

    try {
      observer.observe(root, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
        attributeFilter: ['disabled', 'aria-disabled', 'aria-invalid', 'class', 'style', 'hidden', 'open'],
      });
    } catch {
      resolve();
      return;
    }

    const maxTimer = setTimeout(finish, maxWaitMs);
    bumpIdle();
  });
}

export async function executeAutofillActions(
  plan: AutofillPlan,
  options: {
    onBeforeAction?: (index: number) => void;
    hostEl?: Element | null;
  } = {},
): Promise<AutofillResult> {
  const outcomes: AutofillActionOutcome[] = [];
  const undoRecords: UndoRecord[] = [];
  const actedElements = new Set<HTMLElement>();
  const baseline =
    plan.actions.length > 0
      ? collectVerificationSnapshot()
      : { errors: new Set<string>(), controls: new Map<HTMLElement, string>() };
  const baselineErrors = baseline.errors;
  const baselineControls = baseline.controls;
  let appliedCount = 0;

  for (let i = 0; i < plan.actions.length; i += 1) {
    const action = plan.actions[i]!;
    let resolved = resolveSnapshotElement(plan.snapshotId, action.index);

    if (!resolved && action.op === 'click') {
      resolved = findRemountedStepButton(action.label);
    }

    if (!resolved) {
      outcomes.push({ index: action.index, op: action.op, status: 'stale', detail: 'element no longer on page' });
      continue;
    }

    // defense-in-depth: re-check sensitivity (with live section heading), card presence, and real visibility at execution time.
    const liveSection = readFieldSectionHeading(resolved.element, options.hostEl?.id || 'tabwhisker-host');
    if (isSensitiveField(extractSafetyMeta(resolved.element, action.label, liveSection))) {
      outcomes.push({ index: action.index, op: action.op, status: 'blocked', detail: 'sensitive field skipped' });
      continue;
    }
    if (
      action.op === 'fill' &&
      (resolved.element instanceof HTMLInputElement || resolved.element instanceof HTMLTextAreaElement) &&
      hasCardFieldInScope(resolved.element, options.hostEl ?? null, options.hostEl?.id || 'tabwhisker-host')
    ) {
      outcomes.push({ index: action.index, op: action.op, status: 'blocked', detail: 'bank card field in form' });
      continue;
    }
    if (
      action.op === 'fill' &&
      (resolved.element instanceof HTMLInputElement || resolved.element instanceof HTMLTextAreaElement) &&
      !isElementVisiblyFillableDom(resolved.element, options.hostEl ?? null)
    ) {
      outcomes.push({ index: action.index, op: action.op, status: 'blocked', detail: 'hidden or covered field skipped' });
      continue;
    }

    options.onBeforeAction?.(action.index);
    actedElements.add(resolved.element);
    actedElements.add(resolved.visualTarget);
    const undo = captureUndo(resolved, action);

    let applied = false;
    let failureDetail = 'protected editor rejected synthetic input';
    try {
      switch (action.op) {
        case 'fill':
          applied = isComboboxInput(resolved.element)
            ? await applyComboboxSelectDom(resolved, action.value ?? '')
            : applyFillDom(resolved.element, action.value ?? '');
          break;
        case 'select':
          applied = applySelectDom(resolved.element, action.value ?? '');
          break;
        case 'check':
          applied = applyCheckDom(resolved, true);
          break;
        case 'uncheck':
          applied = applyCheckDom(resolved, false);
          break;
        case 'click-option':
        case 'click': {
          let target = resolved;
          if (isControlDisabled(target.element)) {
            const becameEnabled = i > 0 ? await waitUntilEnabled(target.element, 900) : false;
            if (!becameEnabled) {
              // check if the button remounted as an enabled node during the wait.
              const remounted =
                action.op === 'click' ? findRemountedStepButton(action.label) : null;
              if (remounted && !isControlDisabled(remounted.element)) {
                target = remounted;
              } else {
                failureDetail = 'button is disabled';
                applied = false;
                break;
              }
            }
          }
          target.visualTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          dispatchClickSequence(target.visualTarget);
          applied = true;
          break;
        }
        case 'combobox-select':
          applied = await applyComboboxSelectDom(resolved, action.value ?? '');
          break;
      }
    } catch {
      applied = false;
    }

    if (applied) {
      undoRecords.push(undo);
      appliedCount += 1;
      outcomes.push({ index: action.index, op: action.op, status: 'applied' });
    } else {
      outcomes.push({
        index: action.index,
        op: action.op,
        status: action.op === 'fill' ? 'needs-trusted' : 'failed',
        detail: failureDetail,
      });
    }

    // give reactive UIs extra settle time before clicking a trailing step button
    // (e.g. picking an answer before clicking Next / Suivant).
    if (i < plan.actions.length - 1) {
      const nextAction = plan.actions[i + 1];
      const fieldDelay = plan.actions.length > 16 ? 25 : 45;
      await delay(nextAction?.op === 'click' ? 200 : fieldDelay);
    }
  }

  const applyId = commitUndoRecords(undoRecords);

  let verification: AutofillVerification | undefined;
  if (appliedCount > 0) {
    await waitForDomSettle();
    const after = collectVerificationSnapshot();
    const newErrors = [...after.errors].filter((msg) => !baselineErrors.has(msg)).slice(0, 4);

    const unlockedLabels: string[] = [];
    let unlockedFields = 0;
    for (const [el, label] of after.controls.entries()) {
      if (baselineControls.has(el) || actedElements.has(el)) continue;
      unlockedFields += 1;
      if (unlockedLabels.length < 4 && label && !unlockedLabels.includes(label)) {
        unlockedLabels.push(label);
      }
    }

    if (newErrors.length > 0 || unlockedFields > 0) {
      verification = {
        ...(newErrors.length > 0 ? { validationErrors: newErrors } : {}),
        ...(unlockedFields > 0 ? { unlockedFields } : {}),
        ...(unlockedLabels.length > 0 ? { unlockedLabels } : {}),
      };
    }
  }

  return {
    ok: appliedCount > 0 || plan.actions.length === 0,
    ...(applyId ? { applyId } : {}),
    appliedCount,
    totalCount: plan.actions.length,
    outcomes,
    ...(verification ? { verification } : {}),
  };
}

export function undoAutofill(applyId?: string): UndoResult {
  let key = applyId;
  if (!key) {
    const keys = [...undoHistory.keys()];
    key = keys[keys.length - 1];
  }
  if (!key) return { ok: false, restoredCount: 0, error: 'nothing to undo.' };

  const records = undoHistory.get(key);
  if (!records) return { ok: false, restoredCount: 0, error: 'undo record expired.' };
  undoHistory.delete(key);

  let restoredCount = 0;
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const record = records[i]!;
    const el = record.element.deref();
    if (!el || !el.isConnected) continue;

    try {
      if (record.kind === 'input-value' && (isInputEl(el) || isTextAreaEl(el))) {
        setNativeValue(el, record.prevValue ?? '');
        dispatchInputSequence(el, record.prevValue ?? '');
        restoredCount += 1;
      } else if (record.kind === 'select' && isSelectEl(el)) {
        setNativeValue(el, record.prevValue ?? '');
        dispatchInputSequence(el, record.prevValue ?? '');
        restoredCount += 1;
      } else if (record.kind === 'checked') {
        const priorRadio = record.prevGroupRadio?.deref();
        if (priorRadio && priorRadio.isConnected) {
          setNativeChecked(priorRadio, true);
          dispatchInputSequence(priorRadio, 'true');
          restoredCount += 1;
        } else {
          const visual = record.visualTarget.deref() ?? el;
          const resolved: ResolvedElement = {
            element: el,
            visualTarget: visual.isConnected ? visual : el,
            frameOffset: { x: 0, y: 0 },
          };
          if (applyCheckDom(resolved, record.prevChecked === true)) {
            restoredCount += 1;
          }
        }
      } else if (record.kind === 'contenteditable') {
        applyFillDom(el, record.prevText ?? '');
        restoredCount += 1;
      }
    } catch {
      // keep restoring the rest of the batch even if one element threw.
    }
  }

  return { ok: restoredCount > 0, restoredCount };
}
