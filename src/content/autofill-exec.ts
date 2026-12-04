// executes validated autofill actions against live DOM elements using
// framework-safe native setters and realistic pointer/input event sequences,
// with optional CDP trusted-input fallback and full 1-click Undo restoration.

import {
  isSensitiveField,
  type AutofillAction,
  type AutofillActionOutcome,
  type AutofillPlan,
  type AutofillResult,
  type UndoResult,
} from '~/shared/autofill';
import type { AckReply, CdpInputRequest, RuntimeMessage } from '~/shared/protocol';
import {
  extractSafetyMeta,
  getVisualRect,
  resolveSnapshotElement,
  type ResolvedElement,
} from './snapshot';

interface UndoRecord {
  element: WeakRef<HTMLElement>;
  visualTarget: WeakRef<HTMLElement>;
  kind: 'input-value' | 'select' | 'checked' | 'contenteditable' | 'click';
  prevValue?: string;
  prevChecked?: boolean;
  prevGroupRadio?: WeakRef<HTMLInputElement>;
  prevText?: string;
}

const MAX_UNDO_STACK = 5;
const undoHistory = new Map<string, UndoRecord[]>();
let applyCounter = 0;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function setNativeValue(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  if (descriptor?.set) {
    descriptor.set.call(el, value);
  } else {
    el.value = value;
  }
}

function setNativeChecked(el: HTMLInputElement, checked: boolean): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked');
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

  if (el instanceof HTMLSelectElement) {
    return { ...base, kind: 'select', prevValue: el.value };
  }
  if (el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox')) {
    let prevGroupRadio: WeakRef<HTMLInputElement> | undefined;
    if (el.type === 'radio' && el.name && !el.checked) {
      const root: Document | ShadowRoot = el.getRootNode() instanceof ShadowRoot
        ? (el.getRootNode() as ShadowRoot)
        : el.ownerDocument;
      const radios = root.querySelectorAll('input[type="radio"]');
      for (const candidate of radios) {
        if (
          candidate instanceof HTMLInputElement &&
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
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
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

  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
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
    if (el instanceof HTMLInputElement && el.type === 'number') {
      return Number(el.value) === Number(value);
    }
    return el.value.trim() === value.trim();
  }

  if (el.isContentEditable || el.getAttribute('role') === 'textbox') {
    const doc = el.ownerDocument;
    const selection = doc.getSelection();
    if (selection) {
      const range = doc.createRange();
      range.selectNodeContents(el);
      selection.removeAllRanges();
      selection.addRange(range);
    }

    let inserted = false;
    try {
      inserted = doc.execCommand('insertText', false, value);
    } catch {
      inserted = false;
    }

    if (!inserted) {
      el.textContent = value;
      dispatchInputSequence(el, value);
    } else {
      el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    }

    const current = (el.innerText || el.textContent || '').trim();
    const target = value.trim();
    return target === '' ? current === '' : current.includes(target) || target.includes(current);
  }

  return false;
}

function applySelectDom(el: HTMLElement, value: string): boolean {
  if (!(el instanceof HTMLSelectElement)) return false;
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
  if (el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox')) {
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

  if (element instanceof HTMLInputElement && (element.type === 'radio' || element.type === 'checkbox')) {
    setNativeChecked(element, wantChecked);
    dispatchInputSequence(element, String(wantChecked));
    return element.checked === wantChecked;
  }

  return afterClick !== before;
}

async function applyComboboxSelectDom(resolved: ResolvedElement, value: string): Promise<boolean> {
  const { element, visualTarget } = resolved;
  visualTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  dispatchClickSequence(visualTarget);
  await delay(120);

  const needle = value.trim().toLowerCase();
  const doc = element.ownerDocument;
  const candidates = [...doc.querySelectorAll('[role="option"], [role="menuitem"], li, button')].filter(
    (node): node is HTMLElement => node instanceof HTMLElement && node.offsetParent !== null,
  );

  const match =
    candidates.find((node) => (node.textContent ?? '').trim().toLowerCase() === needle) ??
    candidates.find((node) => (node.textContent ?? '').trim().toLowerCase().includes(needle));

  if (!match) return false;
  dispatchClickSequence(match);
  return true;
}

async function tryCdpFallback(
  resolved: ResolvedElement,
  action: AutofillAction,
): Promise<boolean> {
  const rect = getVisualRect(resolved);
  const request: CdpInputRequest = {
    op: action.op === 'fill' ? 'fill' : 'click',
    x: Math.round(rect.left + rect.width / 2),
    y: Math.round(rect.top + rect.height / 2),
    ...(action.op === 'fill' ? { value: action.value ?? '' } : {}),
  };

  try {
    const reply = (await chrome.runtime.sendMessage({
      type: 'cdp-trusted-input',
      request,
    } satisfies RuntimeMessage)) as AckReply | undefined;
    return reply?.ok === true;
  } catch {
    return false;
  }
}

export async function executeAutofillActions(
  plan: AutofillPlan,
  options: { useCdpFallback?: boolean; onBeforeAction?: (index: number) => void } = {},
): Promise<AutofillResult> {
  const outcomes: AutofillActionOutcome[] = [];
  const undoRecords: UndoRecord[] = [];
  let appliedCount = 0;

  for (let i = 0; i < plan.actions.length; i += 1) {
    const action = plan.actions[i]!;
    const resolved = resolveSnapshotElement(plan.snapshotId, action.index);

    if (!resolved) {
      outcomes.push({ index: action.index, op: action.op, status: 'stale', detail: 'element no longer on page' });
      continue;
    }

    // defense-in-depth: re-check sensitivity at execution time.
    if (isSensitiveField(extractSafetyMeta(resolved.element, action.label))) {
      outcomes.push({ index: action.index, op: action.op, status: 'blocked', detail: 'sensitive field skipped' });
      continue;
    }

    options.onBeforeAction?.(action.index);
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
        case 'click-option':
          resolved.visualTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          dispatchClickSequence(resolved.visualTarget);
          applied = true;
          break;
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
    } else if (options.useCdpFallback && (action.op === 'fill' || action.op === 'click-option' || action.op === 'check')) {
      const cdpOk = await tryCdpFallback(resolved, action);
      if (cdpOk) {
        undoRecords.push(undo);
        appliedCount += 1;
        outcomes.push({ index: action.index, op: action.op, status: 'applied-cdp' });
      } else {
        outcomes.push({ index: action.index, op: action.op, status: 'failed', detail: 'input rejected value' });
      }
    } else {
      outcomes.push({
        index: action.index,
        op: action.op,
        status: action.op === 'fill' ? 'needs-trusted' : 'failed',
        detail: 'protected editor rejected synthetic input',
      });
    }

    // brief pacing between multi-field steps so reactive UIs settle cleanly.
    if (i < plan.actions.length - 1) await delay(45);
  }

  let applyId: string | undefined;
  if (undoRecords.length > 0) {
    applyId = `apply-${Date.now().toString(36)}-${(applyCounter += 1)}`;
    undoHistory.set(applyId, undoRecords);
    while (undoHistory.size > MAX_UNDO_STACK) {
      const oldest = undoHistory.keys().next().value;
      if (oldest) undoHistory.delete(oldest);
      else break;
    }
  }

  return {
    ok: appliedCount > 0 || plan.actions.length === 0,
    ...(applyId ? { applyId } : {}),
    appliedCount,
    totalCount: plan.actions.length,
    outcomes,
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
      if (record.kind === 'input-value' && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) {
        setNativeValue(el, record.prevValue ?? '');
        dispatchInputSequence(el, record.prevValue ?? '');
        restoredCount += 1;
      } else if (record.kind === 'select' && el instanceof HTMLSelectElement) {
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
