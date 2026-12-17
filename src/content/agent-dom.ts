// Deterministic browser-control DOM perception & action executor running inside
// the active page's isolated content-script world.
//
// Design invariants inspired by Nanobrowser v0.3:
// 1. Monotonic, epoch-prefixed refs (`a1`, `a2`, ...) — never reused; WeakRef-backed.
// 2. Read-only observation across DOM, open/closed Shadow DOM, and same-origin frames,
//    with automatic secret masking (`••••••`) and concealed-IDPI text rejection.
// 3. Pre-dispatch actionability (connected, scroll into view, visible, enabled,
//    40ms stability check, hit-test against overlays/clickjacking) & TOCTOU basis re-check.
// 4. Separate reporting of dispatch, page effect, read-back value, and outline diff.

import {
  formatJsonSnapshotPreview,
  formatSelectOptionsHint,
  matchSelectOption,
  truncateOutline8020,
  type AgentDomReply,
  type AgentDomRequest,
} from '~/shared/agent-protocol';
import {
  classifyAgentAction,
  isAgentSecretField,
  MASK_PLACEHOLDER,
  MONEY_AMOUNT_RE,
  quoteFragment,
  siteOfUrl,
  type AgentFormFacts,
} from '~/shared/agent-safety';
import { sanitizeUntrustedText } from '~/shared/autofill';
import type { AckReply, CdpInputRequest, RuntimeMessage } from '~/shared/protocol';
import {
  extractSafetyMeta,
  findAssociatedLabel,
  getAccessibleShadowRoot,
} from './snapshot';

interface RefEntry {
  ref: string;
  element: WeakRef<HTMLElement>;
  visualTarget: WeakRef<HTMLElement>;
  role: string;
  name: string;
  tag: string;
  isSecret: boolean;
  frameOffset: { x: number; y: number };
}

interface OutlineNode {
  ref?: string;
  role: string;
  name: string;
  value?: string;
  checked?: boolean | 'mixed';
  disabled?: boolean;
  expanded?: boolean;
  selected?: boolean;
  href?: string;
  optionsHint?: string;
  isNew?: boolean;
  masked?: boolean;
  line: string;
  top: number;
  bottom: number;
}

const MAX_REFS_PER_OBSERVATION = 400;
const STABLE_GAP_MS = 40;
const STABLE_TOLERANCE_PX = 2;
const SETTLE_QUIET_MS = 80;
const SETTLE_CAP_MS = 650;
const SETTLE_LOADING_CAP_MS = 2_400;
const NATIVE_DATE_INPUT_TYPES = new Set(['date', 'time', 'datetime-local', 'month', 'week']);

const refRegistry = new Map<string, RefEntry>();
const elementToRef = new WeakMap<HTMLElement, string>();
let refCounter = 0;
let activeEpoch = 'a';
let lastOutlineLines: string[] = [];
let lastOutlineNodes: OutlineNode[] = [];
let lastOutlineRev = 0;
let prevSeenRefs = new Set<string>();
let lastObservedUrl = '';

const watchedDocs = new WeakSet<Document>();
const styleCooldowns = new WeakMap<Node, number>();
const pendingSignals: string[] = [];
const MAX_PENDING_SIGNALS = 12;
let navListenersInstalled = false;
let signalListenersInstalled = false;
let unloadingNavigation = false;
let lastMutationAt = 0;
let mutationCount = 0;

function pushSignal(line: string): void {
  const cleaned = line.trim();
  if (!cleaned) return;
  if (pendingSignals[pendingSignals.length - 1] === cleaned) return;
  pendingSignals.push(cleaned);
  if (pendingSignals.length > MAX_PENDING_SIGNALS) {
    pendingSignals.splice(0, pendingSignals.length - MAX_PENDING_SIGNALS);
  }
}

function drainSignals(): string[] {
  return pendingSignals.length ? pendingSignals.splice(0) : [];
}

function mergeSignals(base: string[] = []): string[] {
  const extra = drainSignals();
  if (!extra.length) return base;
  const out = [...base];
  for (const s of extra) {
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

function getNavigationHttpStatus(): number | null {
  try {
    const entries = performance.getEntriesByType('navigation') as (PerformanceNavigationTiming & {
      responseStatus?: number;
    })[];
    const status = entries[0]?.responseStatus;
    return typeof status === 'number' && Number.isInteger(status) && status >= 400 ? status : null;
  } catch {
    return null;
  }
}

function detectJsonPageText(): string | null {
  const ct = (document.contentType ?? '').toLowerCase();
  const body = document.body;
  if (!body) return null;
  const looksLikeJsonUrl =
    /\bjson\b/i.test(ct) || (/\.json(?:$|[?#])/i.test(location.href) && body.children.length <= 2);
  if (!looksLikeJsonUrl) return null;
  const raw = (body.querySelector('pre')?.textContent ?? body.textContent ?? '').trim();
  if (!raw || (raw[0] !== '{' && raw[0] !== '[')) return null;
  return raw;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function isOwnUiNode(node: Node | null, hostId: string): boolean {
  let cur: Node | null = node;
  while (cur) {
    if (cur.nodeType === Node.ELEMENT_NODE) {
      const el = cur as Element;
      if (el.id === hostId || el.hasAttribute('data-tabwhisker-border')) return true;
    }
    cur = cur.parentNode ?? (cur instanceof ShadowRoot ? cur.host : null);
  }
  return false;
}

function watchDocMutations(doc: Document, hostId: string): void {
  if (watchedDocs.has(doc)) return;
  watchedDocs.add(doc);
  try {
    const observer = new MutationObserver((records) => {
      const now = performance.now();
      let real = false;
      for (const r of records) {
        if (isOwnUiNode(r.target, hostId)) continue;
        if (r.attributeName && r.target.nodeType === Node.ELEMENT_NODE) {
          const el = r.target as Element;
          const current = el.getAttributeNS(r.attributeNamespace, r.attributeName);
          if (r.oldValue === current) continue;
          if (r.attributeName === 'style') {
            const last = styleCooldowns.get(el) ?? -1e9;
            styleCooldowns.set(el, now);
            if (now - last <= 200) continue;
          }
        }
        real = true;
      }
      if (real) {
        lastMutationAt = now;
        mutationCount += 1;
      }
    });
    observer.observe(doc.documentElement ?? doc, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeOldValue: true,
      characterData: true,
    });
    const win = doc.defaultView;
    if (win) {
      for (const type of ['input', 'change'] as const) {
        win.addEventListener(
          type,
          (ev) => {
            if (isOwnUiNode(ev.target as Node | null, hostId)) return;
            lastMutationAt = performance.now();
            mutationCount += 1;
          },
          true,
        );
      }
    }
  } catch {
    // ignore restricted frames
  }
}

function ensureDomWatcher(hostId: string): void {
  if (!navListenersInstalled) {
    navListenersInstalled = true;
    for (const ev of ['beforeunload', 'pagehide'] as const) {
      window.addEventListener(ev, () => {
        unloadingNavigation = true;
      });
    }
  }
  if (!signalListenersInstalled) {
    signalListenersInstalled = true;
    window.addEventListener('tw-agent-signal', (ev: Event) => {
      if (!(ev instanceof CustomEvent) || !ev.detail || typeof ev.detail !== 'object') return;
      const d = ev.detail as Record<string, unknown>;
      if (d.kind === 'dialog') {
        const dialogType =
          d.dialogType === 'confirm' || d.dialogType === 'prompt' || d.dialogType === 'beforeunload'
            ? d.dialogType
            : 'alert';
        const decision = d.decision === 'opened' ? 'opened' : 'accepted';
        const msg = quoteFragment(typeof d.message === 'string' ? d.message : '', 180);
        pushSignal(`[dialog ${dialogType} (${decision}): ${msg}]`);
      } else if (d.kind === 'download') {
        const name = typeof d.filename === 'string' && d.filename.trim() ? d.filename : typeof d.href === 'string' ? d.href : 'file';
        pushSignal(`[download link triggered: ${quoteFragment(name, 120)}]`);
      }
    });
    document.addEventListener(
      'click',
      (ev) => {
        const target = ev.target instanceof Element ? ev.target : null;
        const anchor = target?.closest('a');
        if (!(anchor instanceof HTMLAnchorElement)) return;
        if (isOwnUiNode(anchor, hostId)) return;
        const href = anchor.getAttribute('href') ?? '';
        if (anchor.hasAttribute('download') || href.startsWith('blob:')) {
          const name = anchor.getAttribute('download') || anchor.textContent || 'file';
          pushSignal(`[download link triggered: ${quoteFragment(name, 100)}]`);
        }
      },
      true,
    );
  }
  watchDocMutations(document, hostId);
  const scanFrames = (win: Window, depth = 0): void => {
    if (depth > 4) return;
    for (let i = 0; i < win.frames.length; i += 1) {
      try {
        const child = win.frames[i];
        if (child?.document) {
          watchDocMutations(child.document, hostId);
          scanFrames(child, depth + 1);
        }
      } catch {
        // cross-origin iframe
      }
    }
  };
  scanFrames(window);
}

function beginDomAction(hostId: string): { startAt: number; mutationsBefore: number; urlBefore: string } {
  ensureDomWatcher(hostId);
  unloadingNavigation = false;
  return {
    startAt: performance.now(),
    mutationsBefore: mutationCount,
    urlBefore: location.href,
  };
}

async function settleDom(
  hostId: string,
  sinceAt: number,
  mutationsBefore: number,
): Promise<{ reason: 'quiet' | 'navigating' | 'cap'; mutations: number }> {
  ensureDomWatcher(hostId);
  if (unloadingNavigation) {
    return { reason: 'navigating', mutations: mutationCount - mutationsBefore };
  }
  while (true) {
    if (unloadingNavigation) {
      return { reason: 'navigating', mutations: mutationCount - mutationsBefore };
    }
    const elapsed = performance.now() - sinceAt;
    const cap = document.readyState === 'loading' ? SETTLE_LOADING_CAP_MS : SETTLE_CAP_MS;
    if (elapsed >= cap) {
      return { reason: 'cap', mutations: mutationCount - mutationsBefore };
    }
    const quietSince = Math.max(sinceAt, lastMutationAt);
    const quietFor = performance.now() - quietSince;
    if (document.readyState !== 'loading' && quietFor >= SETTLE_QUIET_MS) {
      return { reason: 'quiet', mutations: mutationCount - mutationsBefore };
    }
    const stepWait =
      document.readyState === 'loading' ? 40 : Math.min(40, Math.max(16, SETTLE_QUIET_MS - quietFor));
    await delay(stepWait);
    ensureDomWatcher(hostId);
  }
}

function deepActiveElement(doc: Document): HTMLElement | null {
  let active: Element | null = doc.activeElement;
  for (let i = 0; i < 16 && active && active.shadowRoot?.activeElement; i += 1) {
    active = active.shadowRoot.activeElement;
  }
  return isHtmlEl(active) ? active : null;
}

function isComboboxLike(el: HTMLElement): boolean {
  const role = (el.getAttribute('role') ?? '').toLowerCase();
  return (
    role === 'combobox' ||
    el.hasAttribute('aria-autocomplete') ||
    el.hasAttribute('aria-haspopup') ||
    el.hasAttribute('list')
  );
}

function readControlValue(el: HTMLElement): string {
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    return el.value;
  }
  return (el.innerText || el.textContent || '').trim();
}

function isHtmlEl(node: unknown): node is HTMLElement {
  return Boolean(node && typeof node === 'object' && (node as Node).nodeType === 1);
}

function cleanInline(text: string | null | undefined, max = 90): string {
  if (!text) return '';
  const cleaned = sanitizeUntrustedText(text).replace(/\s+/g, ' ').trim();
  if (cleaned.length <= max) return cleaned;
  return `${cleaned.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

function safeStyle(el: Element): CSSStyleDeclaration | null {
  try {
    return (el.ownerDocument?.defaultView ?? window).getComputedStyle(el);
  } catch {
    return null;
  }
}

function isBoxHidden(el: Element): boolean {
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
  let boxed: Element | null = el;
  let style = safeStyle(boxed);
  // display:contents has no box itself; resolve visibility via nearest boxed ancestor.
  for (let hops = 0; boxed && style?.display === 'contents' && hops < 8; hops += 1) {
    boxed = boxed.parentElement;
    if (!boxed) break;
    if (boxed.hasAttribute('hidden') || boxed.getAttribute('aria-hidden') === 'true') return true;
    style = safeStyle(boxed);
  }
  if (!style) return true;
  if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
    return true;
  }
  const opacity = Number.parseFloat(style.opacity);
  if (Number.isFinite(opacity) && opacity < 0.05) return true;
  return false;
}

function isHiddenEl(el: Element): boolean {
  let cur: Element | null = el;
  for (let depth = 0; cur && depth < 18; depth += 1) {
    if (cur.tagName === 'HTML') break;
    if (isBoxHidden(cur)) return true;
    cur = cur.parentElement;
  }
  return false;
}

function isInteractiveTagOrRole(el: HTMLElement): boolean {
  const tag = el.tagName.toLowerCase();
  if (tag === 'a') return el.hasAttribute('href') || el.getAttribute('role') === 'button';
  if (tag === 'button' || tag === 'select' || tag === 'textarea' || tag === 'summary') return true;
  if (tag === 'input') return (el as HTMLInputElement).type.toLowerCase() !== 'hidden';
  if (el.isContentEditable) return true;
  const role = (el.getAttribute('role') ?? '').toLowerCase();
  if (
    [
      'button',
      'link',
      'textbox',
      'searchbox',
      'combobox',
      'listbox',
      'option',
      'checkbox',
      'radio',
      'switch',
      'tab',
      'menuitem',
      'menuitemcheckbox',
      'menuitemradio',
      'slider',
      'spinbutton',
      'treeitem',
    ].includes(role)
  ) {
    return true;
  }
  const tabIndexAttr = el.getAttribute('tabindex');
  if (tabIndexAttr !== null && Number.parseInt(tabIndexAttr, 10) >= 0) {
    const style = safeStyle(el);
    if (style?.cursor === 'pointer') return true;
  }
  return false;
}

function inferRole(el: HTMLElement): string {
  const explicit = (el.getAttribute('role') ?? '').trim().toLowerCase();
  if (explicit && explicit !== 'presentation' && explicit !== 'none' && explicit !== 'generic') {
    return explicit;
  }
  const tag = el.tagName.toLowerCase();
  if (tag === 'a') return 'link';
  if (tag === 'button' || tag === 'summary') return 'button';
  if (tag === 'textarea') return 'textbox';
  if (tag === 'select') return 'combobox';
  if (/^h[1-6]$/.test(tag)) return `heading`;
  if (tag === 'input') {
    const type = (el as HTMLInputElement).type.toLowerCase();
    if (type === 'submit' || type === 'button' || type === 'reset' || type === 'image') return 'button';
    if (type === 'checkbox') return 'checkbox';
    if (type === 'radio') return 'radio';
    if (type === 'search') return 'searchbox';
    if (type === 'number') return 'spinbutton';
    if (type === 'range') return 'slider';
    return 'textbox';
  }
  if (el.isContentEditable) return 'textbox';
  return tag;
}

function accessibleNameOf(el: HTMLElement): string {
  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel?.trim()) return cleanInline(ariaLabel);
  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy?.trim()) {
    const doc = el.ownerDocument;
    const parts = labelledBy
      .trim()
      .split(/\s+/)
      .map((id) => doc.getElementById(id)?.textContent ?? '')
      .filter(Boolean)
      .join(' ');
    if (parts.trim()) return cleanInline(parts);
  }
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    const associated = findAssociatedLabel(el);
    if (associated?.textContent?.trim()) return cleanInline(associated.textContent);
    if (el instanceof HTMLInputElement && (el.type === 'submit' || el.type === 'button' || el.type === 'reset')) {
      if (el.value.trim()) return cleanInline(el.value);
    }
    if ('placeholder' in el && el.placeholder?.trim()) return cleanInline(el.placeholder);
    if (el.name?.trim()) return cleanInline(el.name);
  }
  const title = el.getAttribute('title');
  if (title?.trim() && !(el.innerText || el.textContent || '').trim()) {
    return cleanInline(title);
  }
  const text = (el.innerText || el.textContent || '').trim();
  if (text) return cleanInline(text);
  const altImg = el.querySelector('img[alt]')?.getAttribute('alt');
  if (altImg?.trim()) return cleanInline(altImg);
  return '';
}

function isDisabledEl(el: HTMLElement): boolean {
  if (
    el instanceof HTMLButtonElement ||
    el instanceof HTMLInputElement ||
    el instanceof HTMLSelectElement ||
    el instanceof HTMLTextAreaElement
  ) {
    if (el.disabled) return true;
  }
  if (el.getAttribute('aria-disabled') === 'true') return true;
  if (el.closest('[inert], fieldset[disabled]')) return true;
  return false;
}

function isEditableEl(el: HTMLElement): boolean {
  if (isDisabledEl(el)) return false;
  if (el instanceof HTMLTextAreaElement) return !el.readOnly;
  if (el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) {
    const t = el.type.toLowerCase();
    if (['button', 'submit', 'reset', 'image', 'file', 'hidden'].includes(t)) return false;
    return !el.readOnly;
  }
  if (el.isContentEditable) return true;
  const role = (el.getAttribute('role') ?? '').toLowerCase();
  return ['textbox', 'searchbox', 'combobox', 'spinbutton', 'checkbox', 'radio', 'switch'].includes(role);
}

function extractNearbyMoney(el: HTMLElement): string {
  const candidates = [el.innerText || el.textContent || '', el.parentElement?.innerText || ''];
  for (const raw of candidates) {
    const trimmed = raw.trim().slice(0, 260);
    const match = MONEY_AMOUNT_RE.exec(trimmed);
    if (match) return match[0].trim();
  }
  return '';
}

function extractFormFacts(el: HTMLElement): AgentFormFacts {
  const tag = el.tagName.toLowerCase();
  const type = el instanceof HTMLInputElement || el instanceof HTMLButtonElement ? el.type.toLowerCase() : '';
  const classParts = [
    typeof el.className === 'string' ? el.className : '',
    el.getAttribute('data-testid') ?? '',
    el.getAttribute('data-test') ?? '',
    el.getAttribute('data-qa') ?? '',
    el.id ?? '',
  ]
    .filter(Boolean)
    .join(' ');
  const isLink = tag === 'a' && el.hasAttribute('href');
  const formEl =
    el instanceof HTMLButtonElement ||
    el instanceof HTMLInputElement ||
    el instanceof HTMLSelectElement ||
    el instanceof HTMLTextAreaElement
      ? el.form
      : el.closest('form');

  const submitter =
    Boolean(formEl) &&
    ((tag === 'button' && (!type || type === 'submit')) ||
      (tag === 'input' && (type === 'submit' || type === 'image')));

  const textEntry =
    tag === 'textarea' ||
    el.isContentEditable ||
    (tag === 'input' &&
      !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image', 'range', 'color', 'hidden'].includes(type));

  const role = (el.getAttribute('role') ?? '').toLowerCase();
  const searchField =
    type === 'search' ||
    role === 'searchbox' ||
    Boolean(el.closest('search, [role="search"]')) ||
    /\b(?:search|recherch|filter|find)\b/i.test(
      `${el.getAttribute('aria-label') ?? ''} ${el.getAttribute('placeholder') ?? ''} ${el.getAttribute('name') ?? ''}`,
    );

  let form: AgentFormFacts['form'] = null;
  if (formEl) {
    const formMethod = (
      el.getAttribute('formmethod') ||
      formEl.getAttribute('method') ||
      'get'
    ).toLowerCase();
    const rawAction = el.getAttribute('formaction') || formEl.getAttribute('action') || formEl.action || '';
    const controls = [...formEl.elements].filter((node): node is HTMLElement => isHtmlEl(node));
    const blockingTypes = new Set(['text', 'search', 'url', 'tel', 'email', 'password', 'number', '']);
    let fields = 0;
    let blockingFields = 0;
    let hasSubmitButton = false;
    let defaultButton: { name: string; disabled: boolean } | null = null;
    for (const ctrl of controls) {
      const cTag = ctrl.tagName.toLowerCase();
      const cType =
        ctrl instanceof HTMLInputElement || ctrl instanceof HTMLButtonElement
          ? ctrl.type.toLowerCase()
          : '';
      if (
        (cTag === 'button' && (!cType || cType === 'submit')) ||
        (cTag === 'input' && (cType === 'submit' || cType === 'image'))
      ) {
        hasSubmitButton = true;
        if (!defaultButton) {
          defaultButton = {
            name: accessibleNameOf(ctrl),
            disabled: isDisabledEl(ctrl),
          };
        }
      } else if (cTag === 'input' || cTag === 'textarea' || cTag === 'select') {
        if (cType !== 'hidden') fields += 1;
        if (cTag === 'input' && blockingTypes.has(cType)) blockingFields += 1;
      }
    }
    const isSearchForm =
      formEl.getAttribute('role') === 'search' ||
      Boolean(formEl.closest('search, [role="search"]')) ||
      (fields <= 1 && formMethod === 'get' && (searchField || Boolean(formEl.querySelector('input[type="search"]'))));
    form = {
      method: formMethod,
      action: rawAction,
      search: isSearchForm,
      fields,
      blockingFields,
      hasSubmitButton,
      defaultButton,
    };
  }

  return {
    tag,
    type,
    classes: classParts.slice(0, 140),
    isLink,
    submitter,
    field: textEntry || tag === 'select',
    form,
    money: extractNearbyMoney(el),
    textEntry,
    searchField,
  };
}

function resolveVisualTarget(el: HTMLElement): HTMLElement {
  if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
    const rect = el.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) {
      const label = findAssociatedLabel(el);
      if (label) return label;
    }
  }
  return el;
}

function assignOrReuseRef(
  el: HTMLElement,
  visualTarget: HTMLElement,
  role: string,
  name: string,
  isSecret: boolean,
  frameOffset: { x: number; y: number },
): string {
  const existing = elementToRef.get(el);
  if (existing && existing.startsWith(activeEpoch) && refRegistry.has(existing)) {
    const entry = refRegistry.get(existing)!;
    entry.role = role;
    entry.name = name;
    entry.isSecret = isSecret;
    entry.visualTarget = new WeakRef(visualTarget);
    entry.frameOffset = frameOffset;
    return existing;
  }
  const ref = `${activeEpoch}${(refCounter += 1)}`;
  elementToRef.set(el, ref);
  refRegistry.set(ref, {
    ref,
    element: new WeakRef(el),
    visualTarget: new WeakRef(visualTarget),
    role,
    name,
    tag: el.tagName.toLowerCase(),
    isSecret,
    frameOffset,
  });
  return ref;
}

function formatOutlineLine(node: OutlineNode, markNew = false): string {
  const bits: string[] = [];
  if (node.ref) bits.push(`${markNew && node.isNew ? '*' : ''}[${node.ref}]`);
  bits.push(node.role);
  if (node.name) bits.push(`"${node.name}"`);
  if (node.value !== undefined) bits.push(`= "${node.value}"`);
  if (node.checked === true) bits.push('(checked)');
  else if (node.checked === 'mixed') bits.push('(mixed)');
  if (node.selected) bits.push('(selected)');
  if (node.expanded !== undefined) bits.push(node.expanded ? '(expanded)' : '(collapsed)');
  if (node.disabled) bits.push('(disabled)');
  if (node.href) bits.push(`-> ${node.href}`);
  if (node.optionsHint) bits.push(node.optionsHint);
  return bits.join(' ');
}

function computeSimpleDiff(prev: string[], next: string[], prevRev: number, nextRev: number): string | null {
  if (!prev.length) return null;
  const prevSet = new Set(prev);
  const nextSet = new Set(next);
  const removed = prev.filter((l) => !nextSet.has(l));
  const added = next.filter((l) => !prevSet.has(l));
  const changed = removed.length + added.length;
  if (changed === 0) return `no outline changes since rev ${prevRev}.`;
  if (changed > Math.max(12, Math.floor(next.length * 0.55))) return null;
  const lines = [`diff rev ${prevRev} -> ${nextRev} (+${added.length} -${removed.length}):`];
  for (const r of removed.slice(0, 30)) lines.push(`- ${r}`);
  for (const a of added.slice(0, 50)) lines.push(`+ ${a}`);
  if (removed.length > 30 || added.length > 50) {
    lines.push('… diff truncated; take a full snapshot to see everything.');
  }
  return lines.join('\n');
}

function captureSnapshot(
  hostId: string,
  req: Extract<AgentDomRequest, { op: 'snapshot' }>,
): AgentDomReply {
  ensureDomWatcher(hostId);
  if (req.epochPrefix && req.epochPrefix !== activeEpoch) {
    activeEpoch = req.epochPrefix;
    refRegistry.clear();
    prevSeenRefs.clear();
    lastOutlineLines = [];
  }
  if (lastObservedUrl && lastObservedUrl !== location.href) {
    prevSeenRefs.clear();
  }
  lastObservedUrl = location.href;

  const mode = req.mode ?? 'all';
  const windowMode = req.window ?? 'near';
  const maxChars = Math.max(1_500, Math.min(24_000, req.maxChars ?? 10_000));
  const viewportH = window.innerHeight || 800;
  const scrollY = window.scrollY || 0;
  const docH = Math.max(
    document.documentElement?.scrollHeight ?? 0,
    document.body?.scrollHeight ?? 0,
    viewportH,
  );

  const winTop =
    windowMode === 'page'
      ? -Infinity
      : windowMode === 'viewport'
        ? -20
        : -viewportH * 0.9;
  const winBottom =
    windowMode === 'page'
      ? Infinity
      : windowMode === 'viewport'
        ? viewportH + 20
        : viewportH * 1.9;

  const nodes: OutlineNode[] = [];
  const discoveredSecrets: string[] = [];
  const currentRefs = new Set<string>();
  let aboveCount = 0;
  let belowCount = 0;
  let refCount = 0;
  let visibleTextLines = 0;
  const visited = new Set<Element>();

  const walk = (root: Document | ShadowRoot | Element, frameOffset: { x: number; y: number }): void => {
    const children = root.children;
    for (const child of children) {
      if (!isHtmlEl(child)) continue;
      if (child.id === hostId || child.hasAttribute('data-tabwhisker-border')) continue;
      if (visited.has(child)) continue;
      visited.add(child);
      if (isBoxHidden(child)) continue;

      const tag = child.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'template') continue;

      if (tag === 'iframe') {
        try {
          const iframeEl = child as HTMLIFrameElement;
          const doc = iframeEl.contentDocument;
          if (doc?.body) {
            const ir = iframeEl.getBoundingClientRect();
            if (ir.width >= 10 && ir.height >= 10) {
              walk(doc.body, { x: frameOffset.x + ir.left, y: frameOffset.y + ir.top });
            }
          }
        } catch {
          // Cross-origin iframe: cannot walk directly here
        }
        continue;
      }

      const interactive = isInteractiveTagOrRole(child);
      const isHeading = /^h[1-6]$/.test(tag) || child.getAttribute('role') === 'heading';
      const ariaRole = (child.getAttribute('role') ?? '').toLowerCase();
      const isAlertOrStatus = ariaRole === 'alert' || ariaRole === 'status';

      if (interactive || (mode === 'all' && (isHeading || isAlertOrStatus || tag === 'p'))) {
        const visualTarget = resolveVisualTarget(child);
        const rect = visualTarget.getBoundingClientRect();
        const top = rect.top + frameOffset.y;
        const bottom = rect.bottom + frameOffset.y;
        const hasBox = rect.width >= 2 && rect.height >= 2;

        if (hasBox) {
          if (bottom < winTop) {
            if (interactive) aboveCount += 1;
          } else if (top > winBottom) {
            if (interactive) belowCount += 1;
          } else if (interactive && refCount < MAX_REFS_PER_OBSERVATION) {
            const role = inferRole(child);
            const safetyMeta = extractSafetyMeta(child);
            let rawVal: string | undefined;
            let checked: boolean | 'mixed' | undefined;
            let optionsHint: string | undefined;
            if (child instanceof HTMLInputElement) {
              if (child.type === 'checkbox' || child.type === 'radio') {
                checked = child.checked;
              } else if (!['button', 'submit', 'reset', 'image'].includes(child.type.toLowerCase())) {
                rawVal = child.value;
              }
            } else if (child instanceof HTMLTextAreaElement) {
              rawVal = child.value;
            } else if (child instanceof HTMLSelectElement) {
              rawVal = child.selectedOptions[0]?.text || child.value;
              const optionLabels = [...child.options]
                .filter((o) => !o.disabled)
                .map((o) => cleanInline(o.text || o.value, 36))
                .filter(Boolean);
              optionsHint = formatSelectOptionsHint(optionLabels, 5) || undefined;
            } else if (child.isContentEditable) {
              rawVal = (child.innerText || child.textContent || '').trim();
            } else if (role === 'checkbox' || role === 'radio' || role === 'switch') {
              const ac = child.getAttribute('aria-checked');
              if (ac === 'true') checked = true;
              else if (ac === 'mixed') checked = 'mixed';
              else if (ac === 'false') checked = false;
            }

            const secret = rawVal !== undefined && isAgentSecretField(safetyMeta, rawVal);
            if (secret && rawVal && rawVal.trim().length >= 6) {
              discoveredSecrets.push(rawVal.trim());
            }

            const name = accessibleNameOf(child);
            const displayValue =
              rawVal === undefined
                ? undefined
                : secret
                  ? rawVal
                    ? MASK_PLACEHOLDER
                    : ''
                  : cleanInline(rawVal, 100);

            const href =
              tag === 'a'
                ? cleanInline((child as HTMLAnchorElement).getAttribute('href') ?? '', 80)
                : undefined;

            const ref = assignOrReuseRef(child, visualTarget, role, name, secret, frameOffset);
            const isNew = prevSeenRefs.size > 0 && !prevSeenRefs.has(ref);
            currentRefs.add(ref);
            refCount += 1;
            const node: OutlineNode = {
              ref,
              role,
              name,
              ...(displayValue !== undefined ? { value: displayValue } : {}),
              ...(checked !== undefined ? { checked } : {}),
              ...(isDisabledEl(child) ? { disabled: true } : {}),
              ...(child.getAttribute('aria-selected') === 'true' ? { selected: true } : {}),
              ...(child.hasAttribute('aria-expanded')
                ? { expanded: child.getAttribute('aria-expanded') === 'true' }
                : {}),
              ...(href && !href.startsWith('javascript:') ? { href } : {}),
              ...(optionsHint ? { optionsHint } : {}),
              ...(isNew ? { isNew: true } : {}),
              ...(secret ? { masked: true } : {}),
              line: '',
              top,
              bottom,
            };
            node.line = formatOutlineLine(node, false);
            nodes.push(node);
          } else if (!interactive && isHeading) {
            const headingText = cleanInline(child.innerText || child.textContent, 100);
            if (headingText) {
              const node: OutlineNode = {
                role: tag,
                name: headingText,
                line: `${tag} "${headingText}"`,
                top,
                bottom,
              };
              nodes.push(node);
            }
          } else if (
            !interactive &&
            (isAlertOrStatus || (tag === 'p' && visibleTextLines < 10)) &&
            !child.querySelector('a,button,input,select,textarea,[role="button"],[role="link"]')
          ) {
            const blockText = cleanInline(child.innerText || child.textContent, 140);
            if (blockText && blockText.length >= 3) {
              visibleTextLines += 1;
              const prefix = isAlertOrStatus ? `[${ariaRole}]` : 'text';
              nodes.push({
                role: prefix,
                name: blockText,
                line: `${prefix} "${blockText}"`,
                top,
                bottom,
              });
            }
          }
        }
      }

      const shadowRoot = getAccessibleShadowRoot(child, hostId);
      if (shadowRoot) walk(shadowRoot, frameOffset);
      walk(child, frameOffset);
    }
  };

  if (document.body) {
    walk(document.body, { x: 0, y: 0 });
  }

  const httpStatus = getNavigationHttpStatus();
  const statusTag = httpStatus ? ` · HTTP ${httpStatus}` : '';
  const header = `${cleanInline(document.title || '(untitled)', 80)} · ${location.href}${statusTag} · viewport ${Math.round(scrollY)}-${Math.round(scrollY + viewportH)} of ${Math.round(docH)} px`;

  const jsonRaw = detectJsonPageText();
  if (jsonRaw !== null && !req.asDiff) {
    const jsonPreview = formatJsonSnapshotPreview(jsonRaw, Math.max(400, maxChars - header.length - 120));
    const notices: string[] = [];
    if (httpStatus) notices.push(`[HTTP ${httpStatus}] Server returned status ${httpStatus}.`);
    if (jsonPreview.truncated) {
      notices.push(`JSON document (${jsonPreview.totalChars} chars); call read() with offset for more.`);
    }
    const signals = drainSignals();
    lastOutlineRev += 1;
    lastOutlineNodes = [];
    lastOutlineLines = [];
    prevSeenRefs = new Set<string>();
    return {
      ok: true,
      url: location.href,
      title: document.title || '',
      text: `snapshot · rev ${lastOutlineRev} · json`,
      pageContent: `${header}\n${jsonPreview.summary}\n${jsonPreview.preview}`,
      notices,
      ...(signals.length ? { signals } : {}),
      discoveredSecrets,
    };
  }

  const canonicalRaw = nodes.map((n) => n.line);
  const markedRaw = nodes.map((n) => formatOutlineLine(n, true));
  const bodyBudget = Math.max(400, maxChars - header.length - 1);

  const { keptLines: canonicalKept, cutCount } = truncateOutline8020(canonicalRaw, bodyBudget);
  const { keptLines: markedKept } = truncateOutline8020(markedRaw, bodyBudget);

  const notices: string[] = [];
  if (httpStatus) notices.push(`[HTTP ${httpStatus}] Server returned status ${httpStatus}.`);
  if (aboveCount > 0) notices.push(`… ${aboveCount} more actionable elements above viewport. Scroll up or use find.`);
  if (belowCount > 0) notices.push(`… ${belowCount} more actionable elements below viewport. Scroll down or use find.`);
  if (cutCount > 0) notices.push(`… ${cutCount} middle lines omitted at ${maxChars} chars. Use scroll or find.`);

  const prevRev = lastOutlineRev;
  lastOutlineRev += 1;
  const fullBody = [header, ...markedKept].join('\n');
  const diffText = req.asDiff ? computeSimpleDiff(lastOutlineLines, canonicalKept, prevRev, lastOutlineRev) : null;
  const signals = drainSignals();
  lastOutlineLines = canonicalKept;
  lastOutlineNodes = nodes;
  prevSeenRefs = currentRefs;

  return {
    ok: true,
    url: location.href,
    title: document.title || '',
    text: `snapshot · rev ${lastOutlineRev} · ${refCount} refs`,
    pageContent: diffText ?? fullBody,
    notices,
    ...(signals.length ? { signals } : {}),
    discoveredSecrets,
  };
}

function findElements(req: Extract<AgentDomRequest, { op: 'find' }>): AgentDomReply {
  const roleQ = req.role?.trim().toLowerCase();
  const nameQ = req.name?.trim().toLowerCase();
  const textQ = req.text?.trim().toLowerCase();
  const limit = Math.max(1, Math.min(40, req.limit ?? 20));
  const matches = lastOutlineNodes.filter((n) => {
    if (!n.ref) return false;
    if (roleQ && n.role.toLowerCase() !== roleQ) return false;
    if (nameQ && !n.name.toLowerCase().includes(nameQ)) return false;
    if (
      textQ &&
      !n.name.toLowerCase().includes(textQ) &&
      !(n.value && !n.masked && n.value.toLowerCase().includes(textQ))
    ) {
      return false;
    }
    return true;
  });
  const shown = matches.slice(0, limit);
  const notices =
    matches.length > limit
      ? [`… ${matches.length - limit} more matches; narrow query or raise limit.`]
      : [];
  return {
    ok: true,
    url: location.href,
    title: document.title || '',
    text: `find · ${matches.length} match${matches.length === 1 ? '' : 'es'}`,
    pageContent: shown.length ? shown.map((n) => n.line).join('\n') : '(no matches)',
    notices,
  };
}

function readPageContent(hostId: string, req: Extract<AgentDomRequest, { op: 'read' }>): AgentDomReply {
  const httpStatus = getNavigationHttpStatus();
  if (!req.ref) {
    const jsonRaw = detectJsonPageText();
    if (jsonRaw !== null) {
      let formatted = jsonRaw;
      try {
        formatted = JSON.stringify(JSON.parse(jsonRaw), null, 2);
      } catch {
        // fallback to raw JSON text
      }
      const offset = Math.max(0, req.offset ?? 0);
      const maxChars = Math.max(500, Math.min(18_000, req.maxChars ?? 8_000));
      const slice = formatted.slice(offset, offset + maxChars);
      const remaining = Math.max(0, formatted.length - (offset + slice.length));
      const notices: string[] = [];
      if (httpStatus) notices.push(`[HTTP ${httpStatus}]`);
      if (remaining > 0) notices.push(`… ${remaining} more characters; call read with offset ${offset + slice.length}.`);
      return {
        ok: true,
        url: location.href,
        title: document.title || '',
        text: `read json · ${slice.length} chars`,
        pageContent: slice,
        notices,
      };
    }
  }
  let root: HTMLElement | null = document.querySelector('main, article, [role="main"]') ?? document.body;
  if (req.ref) {
    const entry = refRegistry.get(req.ref);
    const el = entry?.element.deref();
    if (!el || !el.isConnected) {
      return { ok: false, errorCode: 'REF_UNKNOWN', error: `Ref ${req.ref} is no longer on the page.` };
    }
    root = el;
  }
  if (!root) {
    return { ok: true, url: location.href, title: document.title || '', text: 'read · 0 chars', pageContent: '' };
  }

  const chunks: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let node: Node | null = walker.nextNode();
  while (node) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      if (
        el.id === hostId ||
        el.hasAttribute('data-tabwhisker-border') ||
        isHiddenEl(el) ||
        ['SCRIPT', 'STYLE', 'NOSCRIPT', 'SVG', 'TEMPLATE'].includes(el.tagName)
      ) {
        // Skip subtree
        let next: Node | null = el.nextSibling;
        let parent: Node | null = el.parentNode;
        while (!next && parent && parent !== root) {
          next = parent.nextSibling;
          parent = parent.parentNode;
        }
        node = next;
        continue;
      }
      if (/^H[1-6]$/.test(el.tagName)) {
        const level = Number(el.tagName[1]);
        const txt = cleanInline(el.textContent, 160);
        if (txt) chunks.push(`\n${'#'.repeat(level)} ${txt}\n`);
        // Skip heading children to avoid duplicate text
        let next: Node | null = el.nextSibling;
        let parent: Node | null = el.parentNode;
        while (!next && parent && parent !== root) {
          next = parent.nextSibling;
          parent = parent.parentNode;
        }
        node = next;
        continue;
      }
    } else if (node.nodeType === Node.TEXT_NODE) {
      const parent = node.parentElement;
      if (parent && !isHiddenEl(parent)) {
        const cleaned = sanitizeUntrustedText(node.textContent ?? '').replace(/\s+/g, ' ').trim();
        if (cleaned) chunks.push(cleaned);
      }
    }
    node = walker.nextNode();
  }

  const full = chunks.join('\n').replace(/\n{3,}/g, '\n\n').trim();
  const offset = Math.max(0, req.offset ?? 0);
  const maxChars = Math.max(500, Math.min(18_000, req.maxChars ?? 8_000));
  const slice = full.slice(offset, offset + maxChars);
  const remaining = Math.max(0, full.length - (offset + slice.length));
  const notices: string[] = [];
  if (httpStatus) notices.push(`[HTTP ${httpStatus}] Server returned status ${httpStatus}.`);
  if (remaining > 0) notices.push(`… ${remaining} more characters; call read with offset ${offset + slice.length}.`);
  return {
    ok: true,
    url: location.href,
    title: document.title || '',
    text: `read · ${quoteFragment(document.title || location.href, 60)} · ${slice.length} chars`,
    pageContent: slice,
    notices,
  };
}

function resolveRefEntry(ref: string): { entry: RefEntry; el: HTMLElement; visual: HTMLElement } | AgentDomReply {
  const entry = refRegistry.get(ref);
  if (!entry) {
    return {
      ok: false,
      errorCode: 'REF_UNKNOWN',
      dispatched: false,
      error: `Ref ${ref} is not known in the current observation. Take a snapshot first.`,
    };
  }
  const el = entry.element.deref();
  if (!el || !el.isConnected) {
    return {
      ok: false,
      errorCode: 'NODE_DETACHED',
      dispatched: false,
      error: `Ref ${ref} (${entry.role} "${entry.name}") is no longer in the page.`,
    };
  }
  const visual = entry.visualTarget.deref();
  return { entry, el, visual: visual && visual.isConnected ? visual : el };
}

function describeCoveringElement(hit: Element): string {
  let cur: Element | null = hit;
  let namedOverlay: { role: string; label: string; el: Element } | null = null;
  for (let depth = 0; cur && depth < 8; depth += 1) {
    if (cur.tagName === 'BODY' || cur.tagName === 'HTML') break;
    const role = (cur.getAttribute('role') ?? '').toLowerCase();
    const tag = cur.tagName.toLowerCase();
    const isOverlay =
      role === 'dialog' ||
      role === 'alertdialog' ||
      cur.getAttribute('aria-modal') === 'true' ||
      tag === 'dialog' ||
      tag === 'header' ||
      tag === 'footer';
    const label =
      cur.getAttribute('aria-label') ||
      cur.querySelector('h1, h2, h3, [role="heading"]')?.textContent ||
      '';
    const cleaned = cleanInline(label, 50);
    if (isOverlay || (cleaned && cur.getAttribute('role'))) {
      namedOverlay = { role: role || tag, label: cleaned, el: cur };
      break;
    }
    cur = cur.parentElement;
  }
  if (namedOverlay) {
    const closeBtn = namedOverlay.el.querySelector(
      'button[aria-label*="close" i], button[aria-label*="dismiss" i], button[aria-label*="fermer" i], button[aria-label*="accept" i]',
    );
    const closeHint = closeBtn
      ? ` (close/accept button available: ${quoteFragment(accessibleNameOf(closeBtn as HTMLElement), 30)})`
      : '';
    return `${namedOverlay.role}${namedOverlay.label ? ` ${quoteFragment(namedOverlay.label, 50)}` : ''}${closeHint}`;
  }
  const covering = cleanInline(hit.textContent || hit.tagName.toLowerCase(), 60);
  return quoteFragment(covering);
}

async function checkActionable(
  el: HTMLElement,
  visual: HTMLElement,
  entry: RefEntry,
  needs: { pointer: boolean; editable?: boolean },
): Promise<{ ok: true; x: number; y: number } | AgentDomReply> {
  if (isDisabledEl(el)) {
    return {
      ok: false,
      errorCode: 'DISABLED',
      dispatched: false,
      error: `[${entry.ref}] ${entry.role} "${entry.name}" is disabled.`,
    };
  }
  if (needs.editable && !isEditableEl(el)) {
    return {
      ok: false,
      errorCode: 'NOT_EDITABLE',
      dispatched: false,
      error: `[${entry.ref}] ${entry.role} "${entry.name}" does not accept input.`,
    };
  }
  visual.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  await delay(25);

  const r1 = visual.getBoundingClientRect();
  if (r1.width < 2 || r1.height < 2 || isHiddenEl(visual)) {
    return {
      ok: false,
      errorCode: 'NOT_VISIBLE',
      dispatched: false,
      error: `[${entry.ref}] ${entry.role} "${entry.name}" is not visible.`,
    };
  }
  const x1 = r1.left + r1.width / 2;
  const y1 = r1.top + r1.height / 2;
  await delay(STABLE_GAP_MS);
  const r2 = visual.getBoundingClientRect();
  const x2 = r2.left + r2.width / 2;
  const y2 = r2.top + r2.height / 2;
  if (Math.abs(x1 - x2) > STABLE_TOLERANCE_PX || Math.abs(y1 - y2) > STABLE_TOLERANCE_PX) {
    return {
      ok: false,
      errorCode: 'NOT_VISIBLE',
      dispatched: false,
      error: `[${entry.ref}] ${entry.role} "${entry.name}" is still moving.`,
    };
  }

  if (needs.pointer) {
    const doc = visual.ownerDocument;
    const hit = doc.elementFromPoint(x2, y2);
    if (hit && hit !== el && hit !== visual && !visual.contains(hit) && !el.contains(hit)) {
      const assoc = findAssociatedLabel(el);
      const hitInLabel = assoc && (hit === assoc || assoc.contains(hit));
      if (!hitInLabel && !hit.closest('#tabwhisker-host')) {
        return {
          ok: false,
          errorCode: 'OBSCURED',
          dispatched: false,
          error: `[${entry.ref}] ${entry.role} "${entry.name}" is covered by ${describeCoveringElement(hit)} at its click point.`,
        };
      }
    }
  }

  return { ok: true, x: x2 + entry.frameOffset.x, y: y2 + entry.frameOffset.y };
}

function inspectTarget(req: Extract<AgentDomRequest, { op: 'inspect-target' }>): AgentDomReply {
  const resolved = resolveRefEntry(req.ref);
  if (!('entry' in resolved)) return resolved;
  const { entry, el } = resolved;
  const liveName = accessibleNameOf(el) || entry.name;
  const liveRole = inferRole(el);
  const facts = extractFormFacts(el);
  const safetyMeta = extractSafetyMeta(el);
  const secret = (facts.textEntry || req.textInput === true) && isAgentSecretField(safetyMeta);
  const classified = classifyAgentAction({
    mode: req.mode,
    name: liveName,
    facts,
    url: location.href,
  });

  let destinationHost: string | undefined;
  const destRaw =
    (el instanceof HTMLAnchorElement && el.href) ||
    (facts.form && (facts.submitter || req.mode === 'enter') ? facts.form.action : '');
  if (destRaw) {
    const host = siteOfUrl(destRaw);
    const currentSite = siteOfUrl(location.href);
    if (host && host !== currentSite) destinationHost = host;
  }

  return {
    ok: true,
    url: location.href,
    title: document.title || '',
    inspection: {
      ref: entry.ref,
      role: liveRole,
      name: liveName,
      tag: entry.tag,
      isSecret: secret,
      category: secret ? 'secret' : classified.category,
      reason: secret ? 'secret field (password, card, or verification code)' : classified.reason,
      basis: secret ? 'secret: secret field' : classified.basis,
      ...(destinationHost ? { destinationHost } : {}),
    },
  };
}

function setNativeFieldValue(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
): void {
  const win = el.ownerDocument?.defaultView ?? window;
  const proto =
    el instanceof HTMLTextAreaElement
      ? win.HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? win.HTMLSelectElement.prototype
        : win.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
}

function dispatchPointerClick(target: HTMLElement, x: number, y: number): void {
  const win = target.ownerDocument?.defaultView ?? window;
  const init: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: win,
    clientX: x,
    clientY: y,
    button: 0,
    buttons: 1,
  };
  try {
    target.dispatchEvent(new win.PointerEvent('pointerdown', { ...init, pointerId: 1, isPrimary: true }));
  } catch {
    // ignore
  }
  target.dispatchEvent(new win.MouseEvent('mousedown', init));
  target.focus({ preventScroll: true });
  try {
    target.dispatchEvent(new win.PointerEvent('pointerup', { ...init, buttons: 0, pointerId: 1, isPrimary: true }));
  } catch {
    // ignore
  }
  target.dispatchEvent(new win.MouseEvent('mouseup', { ...init, buttons: 0 }));
  target.click();
}

async function tryCdpInput(request: CdpInputRequest): Promise<boolean> {
  try {
    const reply = (await chrome.runtime.sendMessage({
      type: 'cdp-trusted-input',
      request,
    } satisfies RuntimeMessage)) as AckReply | null;
    return reply?.ok === true;
  } catch {
    return false;
  }
}

export interface AgentDomHooks {
  onHighlightAction?: (
    rect: { left: number; top: number; width: number; height: number },
    label: string,
  ) => void;
}

function flashTargetRect(
  visual: HTMLElement,
  frameOffset: { x: number; y: number },
  label: string,
  highlight: boolean | undefined,
  hooks?: AgentDomHooks,
): void {
  if (highlight === false || !hooks?.onHighlightAction) return;
  try {
    const r = visual.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return;
    hooks.onHighlightAction(
      {
        left: r.left + frameOffset.x,
        top: r.top + frameOffset.y,
        width: r.width,
        height: r.height,
      },
      label,
    );
  } catch {
    // Non-fatal UI feedback
  }
}

async function executeClick(
  hostId: string,
  req: Extract<AgentDomRequest, { op: 'click' }>,
  hooks?: AgentDomHooks,
): Promise<AgentDomReply> {
  const resolved = resolveRefEntry(req.ref);
  if (!('entry' in resolved)) return resolved;
  const { entry, el, visual } = resolved;

  const liveName = accessibleNameOf(el) || entry.name;
  const facts = extractFormFacts(el);
  const current = classifyAgentAction({ mode: 'activate', name: liveName, facts, url: location.href });
  if (req.expectedBasis && current.basis !== req.expectedBasis) {
    return {
      ok: false,
      errorCode: 'TARGET_CHANGED',
      dispatched: false,
      error: `[${entry.ref}] changed before dispatch (${current.basis}). Nothing was clicked.`,
    };
  }

  const actionable = await checkActionable(el, visual, entry, { pointer: true });
  if (!('x' in actionable)) return actionable;

  const ctx = beginDomAction(hostId);
  const textLenBefore = (document.body?.innerText ?? '').length;
  const checkedBefore = el instanceof HTMLInputElement ? el.checked : el.getAttribute('aria-checked');
  const expandedBefore = el.getAttribute('aria-expanded');

  flashTargetRect(visual, entry.frameOffset, `click ${entry.role}`, req.highlight, hooks);
  dispatchPointerClick(visual, actionable.x, actionable.y);
  let settled = await settleDom(hostId, ctx.startAt, ctx.mutationsBefore);

  let changed =
    settled.reason === 'navigating' ||
    settled.mutations > 0 ||
    location.href !== ctx.urlBefore ||
    Math.abs((document.body?.innerText ?? '').length - textLenBefore) > 3 ||
    (el instanceof HTMLInputElement && el.checked !== checkedBefore) ||
    el.getAttribute('aria-checked') !== checkedBefore ||
    el.getAttribute('aria-expanded') !== expandedBefore ||
    !el.isConnected;

  if (!changed && req.useCdpFallback) {
    const cdpOk = await tryCdpInput({ op: 'click', x: actionable.x, y: actionable.y });
    if (cdpOk) {
      settled = await settleDom(hostId, ctx.startAt, ctx.mutationsBefore);
      changed =
        settled.reason === 'navigating' ||
        settled.mutations > 0 ||
        location.href !== ctx.urlBefore ||
        Math.abs((document.body?.innerText ?? '').length - textLenBefore) > 3 ||
        !el.isConnected;
    }
  }

  const navigated = settled.reason === 'navigating' || location.href !== ctx.urlBefore;
  const signals: string[] = [];
  if (navigated) signals.push(`navigated to ${location.href}`);
  if (!el.isConnected) signals.push('target removed');
  if (el instanceof HTMLInputElement && el.checked !== checkedBefore) signals.push(`checked=${el.checked}`);
  if (el.getAttribute('aria-expanded') !== expandedBefore) {
    signals.push(`expanded=${el.getAttribute('aria-expanded')}`);
  }
  if (!signals.length && changed) signals.push('page updated');
  const mergedSignals = mergeSignals(signals);

  return {
    ok: true,
    dispatched: true,
    effect: changed ? 'changed' : 'none',
    ...(navigated ? { navigated: true } : {}),
    signals: mergedSignals,
    url: location.href,
    title: document.title || '',
    text: `click [${entry.ref}] ${entry.role} ${quoteFragment(liveName, 50)} · dispatched · effect: ${changed ? 'changed' : 'none'}${mergedSignals.length ? ` (${mergedSignals.join(', ')})` : ''}`,
  };
}

async function executeSet(
  hostId: string,
  req: Extract<AgentDomRequest, { op: 'set' }>,
  hooks?: AgentDomHooks,
): Promise<AgentDomReply> {
  const resolved = resolveRefEntry(req.ref);
  if (!('entry' in resolved)) return resolved;
  const { entry, el, visual } = resolved;

  if (isAgentSecretField(extractSafetyMeta(el))) {
    return {
      ok: false,
      errorCode: 'SECRET_FIELD',
      dispatched: false,
      error: `[${entry.ref}] is a secret field (password, card, or code). Handing over to user.`,
    };
  }

  const actionable = await checkActionable(el, visual, entry, { pointer: false, editable: true });
  if (!('x' in actionable)) return actionable;

  const liveName = accessibleNameOf(el) || entry.name;
  flashTargetRect(visual, entry.frameOffset, `set ${entry.role}`, req.highlight, hooks);
  const ctx = beginDomAction(hostId);

  // Boolean controls: checkbox / radio / switch
  if (typeof req.value === 'boolean') {
    if (el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')) {
      if (el.checked !== req.value) {
        dispatchPointerClick(visual, actionable.x, actionable.y);
        await settleDom(hostId, ctx.startAt, ctx.mutationsBefore);
      }
      return {
        ok: true,
        dispatched: true,
        effect: el.checked === req.value ? 'changed' : 'none',
        signals: mergeSignals([`checked=${el.checked}`]),
        url: location.href,
        title: document.title || '',
        text: `set [${entry.ref}] ${quoteFragment(liveName, 50)} = ${String(el.checked)}`,
      };
    }
    const role = (el.getAttribute('role') ?? '').toLowerCase();
    if (role === 'checkbox' || role === 'radio' || role === 'switch') {
      const current = el.getAttribute('aria-checked') === 'true';
      if (current !== req.value) {
        dispatchPointerClick(visual, actionable.x, actionable.y);
        await settleDom(hostId, ctx.startAt, ctx.mutationsBefore);
      }
      const after = el.getAttribute('aria-checked') === 'true';
      return {
        ok: true,
        dispatched: true,
        effect: after === req.value ? 'changed' : 'none',
        signals: mergeSignals([`checked=${after}`]),
        url: location.href,
        title: document.title || '',
        text: `set [${entry.ref}] ${quoteFragment(liveName, 50)} = ${String(after)}`,
      };
    }
  }

  const strValue = String(req.value);

  // Native <select> with value, exact label, prefix, and unique substring matching
  if (el instanceof HTMLSelectElement) {
    const matched = matchSelectOption(
      [...el.options].map((o) => ({
        value: o.value,
        label: cleanInline(o.text || o.value, 80),
        disabled: o.disabled,
      })),
      strValue,
    );
    if (!matched.ok) {
      return {
        ok: false,
        errorCode: 'ACTION_FAILED',
        dispatched: false,
        error: `${matched.error} in [${entry.ref}].`,
      };
    }
    setNativeFieldValue(el, matched.value);
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    await settleDom(hostId, ctx.startAt, ctx.mutationsBefore);
    return {
      ok: true,
      dispatched: true,
      effect: 'changed',
      signals: mergeSignals([`selected="${cleanInline(matched.label, 50)}"`]),
      url: location.href,
      title: document.title || '',
      text: `set [${entry.ref}] ${quoteFragment(liveName, 50)} = ${quoteFragment(matched.label, 50)}`,
    };
  }

  // Native date/time inputs with strict ISO validation
  if (el instanceof HTMLInputElement && NATIVE_DATE_INPUT_TYPES.has(el.type.toLowerCase())) {
    const previous = el.value;
    setNativeFieldValue(el, strValue);
    if (strValue !== '' && el.value !== strValue) {
      setNativeFieldValue(el, previous);
      return {
        ok: false,
        errorCode: 'ACTION_FAILED',
        dispatched: false,
        error: `Invalid native ${el.type} value ${quoteFragment(strValue, 40)}; use ISO format (e.g. YYYY-MM-DD or HH:MM).`,
      };
    }
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    await settleDom(hostId, ctx.startAt, ctx.mutationsBefore);
    return {
      ok: true,
      dispatched: true,
      effect: el.value !== previous ? 'changed' : 'none',
      signals: mergeSignals([`value=${quoteFragment(el.value, 40)}`]),
      url: location.href,
      title: document.title || '',
      text: `set [${entry.ref}] ${quoteFragment(liveName, 50)} = ${quoteFragment(el.value, 40)}`,
    };
  }

  // Input / Textarea / ContentEditable
  el.focus({ preventScroll: true });
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const beforeVal = el.value;
    setNativeFieldValue(el, strValue);
    if (strValue === '') {
      dispatchKey(el, 'Backspace');
    } else {
      const lastChar = strValue[strValue.length - 1];
      if (lastChar) dispatchKey(el, lastChar);
    }
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    await settleDom(hostId, ctx.startAt, ctx.mutationsBefore);
    if (el.value !== strValue && req.useCdpFallback) {
      await tryCdpInput({ op: 'fill', x: actionable.x, y: actionable.y, value: strValue });
      await settleDom(hostId, ctx.startAt, ctx.mutationsBefore);
    }
    const readBack = el.value;
    const changed = readBack !== beforeVal || readBack === strValue;
    return {
      ok: true,
      dispatched: true,
      effect: changed ? 'changed' : 'none',
      signals: mergeSignals([`value=${quoteFragment(readBack, 60)}`]),
      url: location.href,
      title: document.title || '',
      text: `set [${entry.ref}] ${quoteFragment(liveName, 50)} · value is now ${quoteFragment(readBack, 60)}`,
    };
  }

  if (el.isContentEditable) {
    const beforeVal = readControlValue(el);
    const doc = el.ownerDocument;
    const sel = doc.getSelection();
    if (sel) {
      const range = doc.createRange();
      range.selectNodeContents(el);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    if (!doc.execCommand('insertText', false, strValue)) {
      el.textContent = strValue;
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    }
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    await settleDom(hostId, ctx.startAt, ctx.mutationsBefore);
    const readBack = readControlValue(el);
    return {
      ok: true,
      dispatched: true,
      effect: readBack !== beforeVal || readBack === strValue ? 'changed' : 'none',
      signals: mergeSignals([`value=${quoteFragment(readBack, 60)}`]),
      url: location.href,
      title: document.title || '',
      text: `set [${entry.ref}] ${quoteFragment(liveName, 50)} · value is now ${quoteFragment(readBack, 60)}`,
    };
  }

  return {
    ok: false,
    errorCode: 'NOT_EDITABLE',
    dispatched: false,
    error: `[${entry.ref}] cannot accept text.`,
  };
}

function dispatchKey(target: HTMLElement, keySpec: string): void {
  const parts = keySpec.split('+').map((p) => p.trim()).filter(Boolean);
  const key = parts[parts.length - 1] ?? keySpec;
  const ctrlKey = parts.some((p) => /^ctrl|control$/i.test(p));
  const altKey = parts.some((p) => /^alt|option$/i.test(p));
  const shiftKey = parts.some((p) => /^shift$/i.test(p));
  const metaKey = parts.some((p) => /^meta|cmd|command$/i.test(p));

  const init: KeyboardEventInit = {
    key,
    code: key.length === 1 && /[a-z]/i.test(key) ? `Key${key.toUpperCase()}` : key,
    bubbles: true,
    cancelable: true,
    composed: true,
    ctrlKey,
    altKey,
    shiftKey,
    metaKey,
  };
  const downOk = target.dispatchEvent(new KeyboardEvent('keydown', init));
  if (key === 'Enter' && downOk) {
    target.dispatchEvent(new KeyboardEvent('keypress', init));
    if (target instanceof HTMLInputElement && target.form) {
      if (typeof target.form.requestSubmit === 'function') {
        try {
          target.form.requestSubmit();
        } catch {
          target.form.submit();
        }
      }
    } else if (target instanceof HTMLButtonElement || target instanceof HTMLAnchorElement) {
      target.click();
    }
  }
  target.dispatchEvent(new KeyboardEvent('keyup', init));
}

async function executeType(
  hostId: string,
  req: Extract<AgentDomRequest, { op: 'type' }>,
  hooks?: AgentDomHooks,
): Promise<AgentDomReply> {
  let el: HTMLElement | null = null;
  let refLabel = 'focused element';
  let movedOverlay = false;
  const ctx = beginDomAction(hostId);

  if (req.ref) {
    const resolved = resolveRefEntry(req.ref);
    if (!('entry' in resolved)) return resolved;
    el = resolved.el;
    refLabel = `[${resolved.entry.ref}] ${quoteFragment(resolved.entry.name, 40)}`;
    const actionable = await checkActionable(resolved.el, resolved.visual, resolved.entry, {
      pointer: isComboboxLike(resolved.el),
      editable: true,
    });
    if (!('x' in actionable)) return actionable;
    if (isComboboxLike(resolved.el)) {
      dispatchPointerClick(resolved.visual, actionable.x, actionable.y);
      await delay(30);
    } else {
      resolved.el.focus({ preventScroll: true });
    }
    // Comboboxes and custom search inputs often redirect focus into an overlay <input>
    const moved = deepActiveElement(resolved.el.ownerDocument);
    if (moved && moved !== resolved.el && !resolved.el.contains(moved) && isEditableEl(moved)) {
      el = moved;
      movedOverlay = true;
    }
  } else {
    el = deepActiveElement(document);
  }
  if (!el) {
    return { ok: false, errorCode: 'NOT_EDITABLE', dispatched: false, error: 'No focused element to type into.' };
  }
  if (isAgentSecretField(extractSafetyMeta(el))) {
    return {
      ok: false,
      errorCode: 'SECRET_FIELD',
      dispatched: false,
      error: `${refLabel} is a secret field. Handing over to user.`,
    };
  }

  const beforeVal = readControlValue(el);
  const activeEntry = req.ref ? refRegistry.get(req.ref) : undefined;
  flashTargetRect(el, activeEntry?.frameOffset ?? { x: 0, y: 0 }, 'type', req.highlight, hooks);
  el.focus({ preventScroll: true });
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
    const nextVal = `${el.value}${req.text}`;
    setNativeFieldValue(el, nextVal);
    const lastChar = req.text ? req.text[req.text.length - 1] : '';
    if (lastChar) dispatchKey(el, lastChar);
    el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  } else if (el.isContentEditable) {
    const doc = el.ownerDocument;
    if (!doc.execCommand('insertText', false, req.text)) {
      el.textContent = `${el.textContent ?? ''}${req.text}`;
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    }
    el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  }
  if (req.submit) {
    dispatchKey(el, 'Enter');
  }
  const settled = await settleDom(hostId, ctx.startAt, ctx.mutationsBefore);
  const readBack = readControlValue(el);
  const navigated = settled.reason === 'navigating' || location.href !== ctx.urlBefore;
  const changed = navigated || settled.mutations > 0 || readBack !== beforeVal;
  const noteOverlay = movedOverlay ? ' (into focused overlay input)' : '';
  const extraSignals = drainSignals();
  return {
    ok: true,
    dispatched: true,
    effect: changed ? 'changed' : 'none',
    ...(navigated ? { navigated: true } : {}),
    ...(extraSignals.length ? { signals: extraSignals } : {}),
    url: location.href,
    title: document.title || '',
    text: `type into ${refLabel}${noteOverlay} (${req.text.length} chars${req.submit ? ' + Enter' : ''}) · value is now ${quoteFragment(readBack, 60)}`,
  };
}

async function executePress(
  hostId: string,
  req: Extract<AgentDomRequest, { op: 'press' }>,
  hooks?: AgentDomHooks,
): Promise<AgentDomReply> {
  let target: HTMLElement = deepActiveElement(document) ?? document.body;
  let label = 'page';
  if (req.ref) {
    const resolved = resolveRefEntry(req.ref);
    if (!('entry' in resolved)) return resolved;
    target = resolved.el;
    label = `[${resolved.entry.ref}] ${quoteFragment(resolved.entry.name, 40)}`;
    flashTargetRect(resolved.visual, resolved.entry.frameOffset, `press ${req.key}`, req.highlight, hooks);
    target.focus({ preventScroll: true });
  }
  const ctx = beginDomAction(hostId);
  const textBefore = (document.body?.innerText ?? '').length;
  dispatchKey(target, req.key);
  const settled = await settleDom(hostId, ctx.startAt, ctx.mutationsBefore);
  const navigated = settled.reason === 'navigating' || location.href !== ctx.urlBefore;
  const changed =
    navigated ||
    settled.mutations > 0 ||
    Math.abs((document.body?.innerText ?? '').length - textBefore) > 3;
  const extraSignals = drainSignals();
  return {
    ok: true,
    dispatched: true,
    effect: changed ? 'changed' : 'none',
    ...(navigated ? { navigated: true } : {}),
    ...(extraSignals.length ? { signals: extraSignals } : {}),
    url: location.href,
    title: document.title || '',
    text: `press ${req.key} on ${label} · dispatched · effect: ${changed ? 'changed' : 'none'}`,
  };
}

async function executeHover(
  hostId: string,
  req: Extract<AgentDomRequest, { op: 'hover' }>,
  hooks?: AgentDomHooks,
): Promise<AgentDomReply> {
  const resolved = resolveRefEntry(req.ref);
  if (!('entry' in resolved)) return resolved;
  const { entry, el, visual } = resolved;
  const actionable = await checkActionable(el, visual, entry, { pointer: false });
  if (!('x' in actionable)) return actionable;
  flashTargetRect(visual, entry.frameOffset, `hover ${entry.role}`, req.highlight, hooks);
  const ctx = beginDomAction(hostId);
  const win = visual.ownerDocument?.defaultView ?? window;
  const init: MouseEventInit = {
    bubbles: true,
    cancelable: true,
    composed: true,
    view: win,
    clientX: actionable.x,
    clientY: actionable.y,
  };
  try {
    visual.dispatchEvent(new win.PointerEvent('pointerover', init));
    visual.dispatchEvent(new win.PointerEvent('pointerenter', { ...init, bubbles: false }));
    visual.dispatchEvent(new win.PointerEvent('pointermove', init));
  } catch {
    // ignore
  }
  visual.dispatchEvent(new win.MouseEvent('mouseover', init));
  visual.dispatchEvent(new win.MouseEvent('mouseenter', { ...init, bubbles: false }));
  visual.dispatchEvent(new win.MouseEvent('mousemove', init));
  const settled = await settleDom(hostId, ctx.startAt, ctx.mutationsBefore);
  const changed = settled.mutations > 0;
  const extraSignals = drainSignals();
  return {
    ok: true,
    dispatched: true,
    effect: changed ? 'changed' : 'none',
    ...(extraSignals.length ? { signals: extraSignals } : {}),
    url: location.href,
    title: document.title || '',
    text: `hover [${entry.ref}] ${quoteFragment(entry.name, 50)} · dispatched`,
  };
}

async function executeScroll(
  hostId: string,
  req: Extract<AgentDomRequest, { op: 'scroll' }>,
): Promise<AgentDomReply> {
  const ctx = beginDomAction(hostId);
  if (req.ref) {
    const resolved = resolveRefEntry(req.ref);
    if (!('entry' in resolved)) return resolved;
    resolved.visual.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'nearest' });
    await settleDom(hostId, ctx.startAt, ctx.mutationsBefore);
    const extraSignals = drainSignals();
    return {
      ok: true,
      dispatched: true,
      effect: 'changed',
      ...(extraSignals.length ? { signals: extraSignals } : {}),
      url: location.href,
      title: document.title || '',
      text: `scrolled to [${resolved.entry.ref}] · viewport y=${Math.round(window.scrollY)}`,
    };
  }
  const beforeY = window.scrollY;
  const step = req.amount && req.amount > 0 ? req.amount : Math.round((window.innerHeight || 800) * 0.78);
  const dir = req.direction ?? 'down';
  if (dir === 'top') window.scrollTo({ top: 0, behavior: 'instant' });
  else if (dir === 'bottom') {
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
  } else if (dir === 'up') {
    window.scrollBy({ top: -step, behavior: 'instant' });
  } else {
    window.scrollBy({ top: step, behavior: 'instant' });
  }
  await settleDom(hostId, ctx.startAt, ctx.mutationsBefore);
  const afterY = window.scrollY;
  const changed = Math.abs(afterY - beforeY) > 2;
  const extraSignals = drainSignals();
  return {
    ok: true,
    dispatched: true,
    effect: changed ? 'changed' : 'none',
    ...(extraSignals.length ? { signals: extraSignals } : {}),
    url: location.href,
    title: document.title || '',
    text: `scroll ${dir} · y=${Math.round(beforeY)} -> ${Math.round(afterY)} of ${Math.round(document.documentElement.scrollHeight)} px`,
  };
}

function executeWaitCheck(req: Extract<AgentDomRequest, { op: 'wait-check' }>): AgentDomReply {
  const bodyText = (document.body?.innerText ?? '').toLowerCase();
  let matched = true;
  if (req.text) matched = matched && bodyText.includes(req.text.toLowerCase());
  if (req.goneText) matched = matched && !bodyText.includes(req.goneText.toLowerCase());
  if (req.ref) {
    const entry = refRegistry.get(req.ref);
    const el = entry?.element.deref();
    matched = matched && Boolean(el && el.isConnected && !isHiddenEl(el));
  }
  return { ok: true, matched, url: location.href, title: document.title || '' };
}

export async function handleAgentDomRequest(
  hostId: string,
  req: AgentDomRequest,
  hooks?: AgentDomHooks,
): Promise<AgentDomReply> {
  try {
    switch (req.op) {
      case 'snapshot':
        return captureSnapshot(hostId, req);
      case 'find':
        return findElements(req);
      case 'read':
        return readPageContent(hostId, req);
      case 'inspect-target':
        return inspectTarget(req);
      case 'click':
        return await executeClick(hostId, req, hooks);
      case 'set':
        return await executeSet(hostId, req, hooks);
      case 'type':
        return await executeType(hostId, req, hooks);
      case 'press':
        return await executePress(hostId, req, hooks);
      case 'hover':
        return await executeHover(hostId, req, hooks);
      case 'scroll':
        return await executeScroll(hostId, req);
      case 'wait-check':
        return executeWaitCheck(req);
      case 'ping':
        return { ok: true, url: location.href, title: document.title || '' };
      default:
        return { ok: false, errorCode: 'ACTION_FAILED', error: 'unknown agent dom operation.' };
    }
  } catch (err) {
    return {
      ok: false,
      errorCode: 'ACTION_FAILED',
      dispatched: false,
      error: err instanceof Error ? err.message : 'agent dom operation failed.',
    };
  }
}
