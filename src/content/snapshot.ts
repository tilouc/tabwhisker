// scans the active page (including open shadow roots and same-origin iframes)
// for visible interactive inputs and builds a compact indexed snapshot.
//
// element references stay in memory behind WeakRefs keyed by snapshotId — we
// never mutate page DOM attributes to track targets.

import {
  isSensitiveField,
  MAX_SNAPSHOT_FIELDS,
  MAX_SNAPSHOT_OPTIONS,
  type DomSnapshot,
  type FieldKind,
  type FieldSafetyInput,
  type SnapshotField,
  type SnapshotOption,
} from '~/shared/autofill';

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
  const cleaned = value.replace(/\s+/g, ' ').trim();
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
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
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    if (el.labels && el.labels.length > 0) {
      return el.labels[0] ?? null;
    }
  }
  const wrapping = el.closest('label');
  if (wrapping instanceof HTMLLabelElement) return wrapping;

  if (el.id) {
    const root = el.getRootNode();
    if (root instanceof Document || root instanceof ShadowRoot) {
      const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(el.id) : el.id;
      const found = root.querySelector(`label[for="${escaped}"]`);
      if (found instanceof HTMLLabelElement) return found;
    }
  }
  return null;
}

function readLabelledBy(el: HTMLElement): string {
  const ids = el.getAttribute('aria-labelledby');
  if (!ids) return '';
  const root = el.getRootNode();
  if (!(root instanceof Document || root instanceof ShadowRoot)) return '';
  const parts: string[] = [];
  for (const id of ids.split(/\s+/).filter(Boolean)) {
    const target = root.getElementById(id);
    if (target?.textContent) parts.push(target.textContent);
  }
  return trimText(parts.join(' '), 90);
}

function readAccessibleLabel(el: HTMLElement, visualTarget: HTMLElement): string {
  const byId = readLabelledBy(el);
  if (byId) return byId;

  const ariaLabel = trimText(el.getAttribute('aria-label'), 90);
  if (ariaLabel) return ariaLabel;

  const assocLabel = findAssociatedLabel(el);
  if (assocLabel) {
    const labelText = trimText(assocLabel.innerText || assocLabel.textContent, 90);
    if (labelText) return labelText;
  }

  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const placeholder = trimText(el.placeholder, 80);
    if (placeholder) return placeholder;
  }

  const title = trimText(el.getAttribute('title'), 80);
  if (title) return title;

  const role = (el.getAttribute('role') ?? '').toLowerCase();
  if (
    role === 'radio' ||
    role === 'checkbox' ||
    role === 'switch' ||
    role === 'option' ||
    el.tagName === 'BUTTON'
  ) {
    const ownText = trimText(visualTarget.innerText || visualTarget.textContent, 80);
    if (ownText) return ownText;
  }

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
  if (group instanceof HTMLElement && group !== el) {
    const label = readLabelledBy(group) || trimText(group.getAttribute('aria-label'), 70);
    if (label) return label;
  }

  return undefined;
}

export function extractSafetyMeta(el: HTMLElement, label?: string): FieldSafetyInput {
  const inputType = el instanceof HTMLInputElement ? el.type : el.getAttribute('type') ?? undefined;
  return {
    tagName: el.tagName,
    inputType,
    role: el.getAttribute('role') ?? undefined,
    autocomplete: el.getAttribute('autocomplete') ?? undefined,
    name: el.getAttribute('name') ?? undefined,
    id: el.id || undefined,
    label: label ?? (el.getAttribute('aria-label') || undefined),
    placeholder:
      el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
        ? el.placeholder || undefined
        : el.getAttribute('data-placeholder') ?? undefined,
    text: trimText(el.textContent, 60) || undefined,
  };
}

function isElementHidden(el: HTMLElement): boolean {
  const win = el.ownerDocument.defaultView ?? window;
  const style = win.getComputedStyle(el);
  if (style.display === 'none' || style.visibility === 'hidden') return true;
  if (Number.parseFloat(style.opacity) === 0) return true;
  const rect = el.getBoundingClientRect();
  return rect.width < 2 || rect.height < 2;
}

function isDisabledOrReadOnly(el: HTMLElement): boolean {
  if (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement ||
    el instanceof HTMLButtonElement
  ) {
    if (el.disabled) return true;
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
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
    if (
      type === 'button' ||
      type === 'submit' ||
      type === 'reset' ||
      type === 'file' ||
      type === 'hidden' ||
      type === 'image' ||
      type === 'password'
    ) {
      return null;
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
  if (role === 'radio') return 'radio';
  if (role === 'checkbox') return 'checkbox';
  if (role === 'switch') return 'switch';
  if (role === 'combobox') return 'combobox';
  if (role === 'option') return 'option';
  if (role === 'slider') return 'range';

  if (tag === 'button' && (el.hasAttribute('aria-pressed') || el.hasAttribute('aria-selected'))) {
    return 'option';
  }

  return null;
}

const CANDIDATE_SELECTOR = [
  'input',
  'textarea',
  'select',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
  '[role="radio"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="combobox"]',
  '[role="option"]',
  '[role="slider"]',
  'button[aria-pressed]',
  'button[aria-selected]',
  '.cm-content',
  '.ace_text-input',
].join(', ');

interface CollectedCandidate {
  element: HTMLElement;
  visualTarget: HTMLElement;
  frameElement: HTMLIFrameElement | null;
  kind: FieldKind;
  label: string;
  group?: string;
  value?: string;
  checked?: boolean;
  options?: SnapshotOption[];
  rect: DOMRect;
}

function collectFromRoot(
  root: Document | ShadowRoot,
  hostId: string,
  frameElement: HTMLIFrameElement | null,
  viewport: { width: number; height: number },
  seen: Set<HTMLElement>,
  out: CollectedCandidate[],
  depth = 0,
): void {
  if (depth > 4) return;
  const frameOffset = getFrameOffset(frameElement);

  const nodes = root.querySelectorAll(CANDIDATE_SELECTOR);
  for (const node of nodes) {
    if (!(node instanceof HTMLElement)) continue;
    if (seen.has(node)) continue;
    if (node.id === hostId || node.closest(`#${hostId}`)) continue;
    if (isDisabledOrReadOnly(node)) continue;

    const kind = classifyField(node);
    if (!kind) continue;

    let visualTarget: HTMLElement = node;
    if (isElementHidden(node)) {
      // visually hidden native radios/checkboxes (sr-only) are common in modern
      // UI libraries — fall back to their visible <label>, or editor container.
      if (kind === 'radio' || kind === 'checkbox') {
        const labelEl = findAssociatedLabel(node);
        if (!labelEl || isElementHidden(labelEl)) continue;
        visualTarget = labelEl;
      } else if (kind === 'code-editor') {
        const container = node.closest('.monaco-editor, .ace_editor, .cm-editor');
        if (!(container instanceof HTMLElement) || isElementHidden(container)) continue;
        visualTarget = container;
      } else {
        continue;
      }
    }

    const rawRect = visualTarget.getBoundingClientRect();
    const topRect = new DOMRect(
      rawRect.left + frameOffset.x,
      rawRect.top + frameOffset.y,
      rawRect.width,
      rawRect.height,
    );

    // keep elements intersecting the viewport (with a modest 24px buffer).
    const margin = 24;
    if (
      topRect.bottom < -margin ||
      topRect.top > viewport.height + margin ||
      topRect.right < -margin ||
      topRect.left > viewport.width + margin
    ) {
      continue;
    }

    const label = readAccessibleLabel(node, visualTarget);
    if (isSensitiveField(extractSafetyMeta(node, label))) continue;

    seen.add(node);

    let value: string | undefined;
    let checked: boolean | undefined;
    let options: SnapshotOption[] | undefined;

    if (node instanceof HTMLInputElement) {
      if (kind === 'radio' || kind === 'checkbox') {
        checked = node.checked;
      } else {
        value = trimText(node.value, 120);
      }
    } else if (node instanceof HTMLTextAreaElement) {
      value = trimText(node.value, 120);
    } else if (node instanceof HTMLSelectElement) {
      value = trimText(node.value, 80);
      options = [...node.options].slice(0, MAX_SNAPSHOT_OPTIONS).map((opt) => ({
        value: trimText(opt.value, 60),
        label: trimText(opt.textContent, 60),
      }));
    } else if (kind === 'radio' || kind === 'checkbox' || kind === 'switch') {
      checked = node.getAttribute('aria-checked') === 'true';
    } else if (kind === 'option') {
      checked =
        node.getAttribute('aria-selected') === 'true' ||
        node.getAttribute('aria-pressed') === 'true';
    } else if (kind === 'contenteditable' || kind === 'code-editor') {
      value = trimText(node.innerText || node.textContent, 120);
    }

    const group = readGroupContext(node);
    out.push({
      element: node,
      visualTarget,
      frameElement,
      kind,
      label,
      group,
      value,
      checked,
      options,
      rect: topRect,
    });
  }

  // walk into open shadow roots and same-origin iframes.
  const all = root.querySelectorAll('*');
  for (const el of all) {
    if (el.id === hostId) continue;
    if (el.shadowRoot) {
      collectFromRoot(el.shadowRoot, hostId, frameElement, viewport, seen, out, depth + 1);
    }
    if (el instanceof HTMLIFrameElement && el.id !== hostId) {
      try {
        const childDoc = el.contentDocument;
        if (childDoc && !isElementHidden(el)) {
          collectFromRoot(childDoc, hostId, el, viewport, seen, out, depth + 1);
        }
      } catch {
        // cross-origin iframe — silently skipped.
      }
    }
  }
}

const MAX_PAGE_TEXT_CHARS = 1600;
const SKIP_TEXT_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG', 'IFRAME']);

/** extracts a clean excerpt of visible page prose (excluding tabwhisker & inputs). */
function extractVisiblePageText(hostId: string): string {
  const root = document.body;
  if (!root) return '';
  const chunks: string[] = [];
  let length = 0;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.id === hostId || parent.closest(`#${hostId}`)) return NodeFilter.FILTER_REJECT;
      if (SKIP_TEXT_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
      if (parent.closest('script, style, noscript, template, [aria-hidden="true"]')) {
        return NodeFilter.FILTER_REJECT;
      }
      const text = node.nodeValue?.replace(/\s+/g, ' ').trim();
      if (!text) return NodeFilter.FILTER_SKIP;
      if (isElementHidden(parent)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  let current: Node | null;
  while ((current = walker.nextNode()) !== null && length < MAX_PAGE_TEXT_CHARS) {
    const piece = current.nodeValue?.replace(/\s+/g, ' ').trim();
    if (!piece) continue;
    chunks.push(piece);
    length += piece.length + 1;
  }

  const joined = chunks.join(' ').trim();
  if (joined.length <= MAX_PAGE_TEXT_CHARS) return joined;
  return `${joined.slice(0, MAX_PAGE_TEXT_CHARS - 1).trimEnd()}…`;
}

export function captureDomSnapshot(hostId = 'tabwhisker-host'): DomSnapshot {
  const viewport = {
    width: Math.max(1, window.innerWidth),
    height: Math.max(1, window.innerHeight),
  };

  const candidates: CollectedCandidate[] = [];
  const seen = new Set<HTMLElement>();
  collectFromRoot(document, hostId, null, viewport, seen, candidates);

  // visual reading order: top-to-bottom (16px row bands), then left-to-right.
  candidates.sort((a, b) => {
    const rowDiff = Math.round(a.rect.top / 16) - Math.round(b.rect.top / 16);
    if (rowDiff !== 0) return rowDiff;
    return a.rect.left - b.rect.left;
  });

  const truncated = candidates.length > MAX_SNAPSHOT_FIELDS;
  const kept = candidates.slice(0, MAX_SNAPSHOT_FIELDS);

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
    if (item.group) field.group = item.group;
    if (typeof item.value === 'string' && item.value.length > 0) field.value = item.value;
    if (typeof item.checked === 'boolean') field.checked = item.checked;
    if (item.options?.length) field.options = item.options;
    return field;
  });

  snapshotRegistry.set(snapshotId, elementMap);
  while (snapshotRegistry.size > MAX_RETAINED_SNAPSHOTS) {
    const oldest = snapshotRegistry.keys().next().value;
    if (oldest) snapshotRegistry.delete(oldest);
    else break;
  }

  const pageText = extractVisiblePageText(hostId);

  return {
    snapshotId,
    url: location.href,
    title: document.title || '',
    viewport,
    fields,
    truncated,
    ...(pageText ? { pageText } : {}),
  };
}
