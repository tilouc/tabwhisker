// scroll-locked suggestion borders rendered inside tabwhisker's closed shadow
// root + Cursor-Tab keyboard acceptance (Tab to accept field or plan, Esc to
// dismiss). opacity scales all the way down to 0 (fully transparent) while
// keeping Tab acceptance live. zero timers/listeners run when idle.

import { DEFAULT_ACCENT, normalizeHex, STATUS_TOKENS, themePalette, withAlpha } from '~/shared/accent';
import {
  describeAction,
  isSensitiveField,
  selectNextTabBatch,
  type AutofillAction,
  type AutofillPlan,
  type AutofillResult,
} from '~/shared/autofill';
import { t, type UiLanguage } from '~/shared/i18n';
import {
  detectPersonScope,
  isLongAnswer,
  needsLightCatOutline,
  questionKeyForLabel,
  slotCategoryForKey,
  type FilledValueRecord,
  type MemoryMatch,
} from '~/shared/memory';
import type { RuntimeMessage, SuggestionStyle } from '~/shared/protocol';
import type { ThemeMode } from '~/shared/settings';
import {
  DEFAULT_SHORTCUTS,
  formatShortcutDisplay,
  matchesShortcut,
} from '~/shared/shortcuts';
import { executeAutofillActions } from './autofill-exec';
import { createCatBodySvg, createCatPawsSvg } from './cat-svg';
import {
  collectAncestorBgColors,
  extractSafetyMeta,
  findRemountedStepButton,
  getVisualRect,
  hasCardFieldInScope,
  isElementVisiblyFillableDom,
  readFieldSectionHeading,
  resolveSnapshotElement,
  type ResolvedElement,
} from './snapshot';

export interface CatShowOptions {
  topDomain: string | null;
  lang: UiLanguage;
  hostEl: Element | null;
  onAutoFilled?: (el: HTMLInputElement | HTMLTextAreaElement, value: string) => void;
}

export interface GhostLayout {
  left: number;
  top: number;
  width: number;
  height: number;
  fontFamily: string;
  fontSize: string;
  fontWeight: string;
  letterSpacing: string;
  lineHeight: string;
  paddingTop: string;
  paddingRight: string;
  paddingBottom: string;
  paddingLeft: string;
  textAlign: string;
  multiline: boolean;
}

export function computeGhostLayout(
  el: HTMLElement,
  rect: { left: number; top: number; width: number; height: number },
): GhostLayout {
  const win = el.ownerDocument?.defaultView ?? window;
  const cs = win.getComputedStyle(el);
  const borderTop = Number.parseFloat(cs.borderTopWidth) || 0;
  const borderRight = Number.parseFloat(cs.borderRightWidth) || 0;
  const borderBottom = Number.parseFloat(cs.borderBottomWidth) || 0;
  const borderLeft = Number.parseFloat(cs.borderLeftWidth) || 0;
  const insideWidth = Math.max(0, rect.width - borderLeft - borderRight);
  const insideHeight = Math.max(0, rect.height - borderTop - borderBottom);
  const tag = el.tagName?.toUpperCase() ?? '';
  const multiline =
    tag !== 'INPUT' &&
    (tag === 'TEXTAREA' ||
      el.isContentEditable === true ||
      el.getAttribute?.('role') === 'textbox');
  const paddingTopPx = Number.parseFloat(cs.paddingTop) || 0;
  const paddingBottomPx = Number.parseFloat(cs.paddingBottom) || 0;
  const lineHeight = multiline
    ? cs.lineHeight
    : `${Math.max(0, insideHeight - paddingTopPx - paddingBottomPx)}px`;

  return {
    left: rect.left + borderLeft,
    top: rect.top + borderTop,
    width: insideWidth,
    height: insideHeight,
    fontFamily: cs.fontFamily,
    fontSize: cs.fontSize,
    fontWeight: cs.fontWeight,
    letterSpacing: cs.letterSpacing,
    lineHeight,
    paddingTop: cs.paddingTop,
    paddingRight: cs.paddingRight,
    paddingBottom: cs.paddingBottom,
    paddingLeft: cs.paddingLeft,
    textAlign: cs.textAlign,
    multiline,
  };
}

export function applyGhostLayout(
  ghostEl: HTMLElement,
  layout: GhostLayout,
  rawText: string,
): void {
  ghostEl.style.left = `${layout.left}px`;
  ghostEl.style.top = `${layout.top}px`;
  ghostEl.style.width = `${layout.width}px`;
  ghostEl.style.height = `${layout.height}px`;
  ghostEl.style.fontFamily = layout.fontFamily;
  ghostEl.style.fontSize = layout.fontSize;
  ghostEl.style.fontWeight = layout.fontWeight;
  ghostEl.style.letterSpacing = layout.letterSpacing;
  ghostEl.style.lineHeight = layout.lineHeight;
  ghostEl.style.paddingTop = layout.paddingTop;
  ghostEl.style.paddingRight = layout.paddingRight;
  ghostEl.style.paddingBottom = layout.paddingBottom;
  ghostEl.style.paddingLeft = layout.paddingLeft;
  ghostEl.style.textAlign = layout.textAlign;
  ghostEl.dataset.multiline = String(layout.multiline);
  ghostEl.textContent = layout.multiline ? rawText : rawText.replace(/\s+/g, ' ');
}

export interface AutofillOverlayController {
  setSuggestions(
    plan: AutofillPlan,
    style: SuggestionStyle,
    options?: { focusFirst?: boolean; source?: 'memory' | 'ai' },
  ): void;
  showCatMatch(
    el: HTMLInputElement | HTMLTextAreaElement,
    match: MemoryMatch,
    options: CatShowOptions,
  ): void;
  hideCat(restorePlaceholder?: boolean): void;
  isCatSuppressed(el: HTMLElement): boolean;
  setLanguage(lang: UiLanguage): void;
  getLocalFilledMemoryValues(): FilledValueRecord[];
  recordLocalFilledMemoryValues(records: FilledValueRecord[]): void;
  clearLocalFilledMemoryValues(): void;
  updateStyle(style: SuggestionStyle): void;
  setTheme(theme: ThemeMode, accent: string): void;
  clear(): void;
  setConcealed(concealed: boolean): void;
  flashApplied(snapshotId: string, indices: number[]): void;
  showStatus(
    text: string,
    tone: 'busy' | 'good' | 'bad' | 'info',
    overlayOpacity: number,
    accent: string,
    enabled?: boolean,
  ): void;
  hideStatus(): void;
  acceptCurrent(): Promise<void>;
  dismissCurrent(): void;
  hasActiveSuggestions(): boolean;
  hasActiveCat(): boolean;
}

const DEFAULT_STYLE: SuggestionStyle = {
  overlayOpacity: 0.85,
  tabToAccept: true,
  accent: DEFAULT_ACCENT,
  acceptShortcut: DEFAULT_SHORTCUTS.acceptSuggestion,
  dismissShortcut: DEFAULT_SHORTCUTS.dismissSuggestion,
};

function deepActiveElement(): Element | null {
  let active: Element | null = document.activeElement;
  while (active instanceof HTMLElement && active.shadowRoot?.activeElement) {
    active = active.shadowRoot.activeElement;
  }
  if (active instanceof HTMLIFrameElement) {
    try {
      const inner = active.contentDocument?.activeElement;
      if (inner) active = inner;
    } catch {
      // cross-origin iframe
    }
  }
  return active;
}

function matchesActiveElement(active: Element | null, resolved: ResolvedElement): boolean {
  if (!active) return false;
  if (active === resolved.element || active === resolved.visualTarget) return true;
  if (resolved.element.contains(active) || resolved.visualTarget.contains(active)) return true;
  return false;
}

function resolveActionElement(snapshotId: string, action: AutofillAction): ResolvedElement | null {
  return (
    resolveSnapshotElement(snapshotId, action.index) ??
    (action.op === 'click' ? findRemountedStepButton(action.label) : null)
  );
}

export function createAutofillOverlay(shadow: ShadowRoot): AutofillOverlayController {
  const styleEl = document.createElement('style');
  styleEl.textContent = `
    .autofill-layer {
      position: fixed;
      inset: 0;
      z-index: 2147483645;
      pointer-events: none;
      overflow: hidden;
      transition: opacity 120ms ease-out;
    }
    .autofill-layer[data-concealed='true'] {
      visibility: hidden !important;
    }
    .af-box {
      position: fixed;
      box-sizing: border-box;
      border: 1.5px solid var(--af-accent, #d42675);
      border-radius: 6px;
      background: color-mix(in srgb, var(--af-accent, #d42675) 8%, transparent);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--af-accent, #d42675) 22%, transparent);
      transition: border-color 140ms ease, background 140ms ease, box-shadow 140ms ease, opacity 180ms ease;
    }
    .af-box[data-focused='true'] {
      border-width: 1.5px;
      background: color-mix(in srgb, var(--af-accent, #d42675) 14%, transparent);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--af-accent, #d42675) 34%, transparent);
    }
    .af-box[data-flash='true'] {
      border-color: var(--af-success, #55a676);
      background: var(--af-success-soft, rgba(85, 166, 118, 0.12));
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--af-success, #55a676) 24%, transparent);
    }
    .af-pill {
      position: absolute;
      right: -1px;
      top: -22px;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      max-width: 260px;
      padding: 2px 7px;
      border-radius: 6px;
      background: var(--af-surface, #18181b);
      border: 1px solid var(--af-border, #ffffff24);
      color: var(--af-fg, #ededef);
      font: 500 11px/1.35 system-ui, -apple-system, sans-serif;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      box-shadow: var(--af-shadow, 0 8px 24px -6px rgba(0, 0, 0, 0.48));
    }
    .af-pill[data-pos='top-left'] {
      left: -1px;
      right: auto;
      top: -22px;
    }
    .af-pill[data-pos='inline-right'] {
      left: calc(100% + 6px);
      right: auto;
      top: 50%;
      transform: translateY(-50%);
    }
    .af-pill[data-pos='below'] {
      left: -1px;
      right: auto;
      top: calc(100% + 4px);
    }
    .af-num {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 14px;
      height: 14px;
      padding: 0 3px;
      border-radius: 4px;
      background: var(--af-accent, #d42675);
      color: var(--af-accent-ink, #ffffff);
      font: 700 11px/1 ui-monospace, monospace;
    }
    .af-kbd {
      margin-left: 3px;
      padding: 0 4px;
      border-radius: 4px;
      border: 1px solid var(--af-kbd-border, rgba(255, 255, 255, 0.22));
      background: var(--af-kbd-bg, rgba(255, 255, 255, 0.08));
      color: var(--af-muted, #a1a1aa);
      font: 600 11px/1.35 ui-monospace, monospace;
    }
    .af-ghost {
      position: fixed;
      box-sizing: border-box;
      color: var(--af-ghost-fg, rgba(113, 113, 122, 0.72));
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      pointer-events: none;
      user-select: none;
    }
    .af-ghost[data-multiline='true'] {
      white-space: pre-wrap;
    }
    .af-toast {
      position: fixed;
      right: 16px;
      bottom: 16px;
      z-index: 2147483645;
      pointer-events: none;
      display: none;
      align-items: center;
      gap: 7px;
      padding: 6px 11px;
      border-radius: 10px;
      background: var(--af-surface, #18181b);
      border: 1px solid var(--af-border, #ffffff24);
      color: var(--af-fg, #ededef);
      font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
      box-shadow: var(--af-shadow, 0 8px 24px -6px rgba(0, 0, 0, 0.48));
      transition: opacity 140ms ease-out;
    }
    .af-toast[data-visible='true'] {
      display: inline-flex;
    }
    .af-toast[data-concealed='true'] {
      visibility: hidden !important;
    }
    .af-toast[data-tone='good'] {
      border-color: var(--af-success, #4fb477);
    }
    .af-toast[data-tone='bad'] {
      border-color: var(--af-destructive, #e0564f);
    }
    .af-toast[data-tone='info'] {
      border-color: var(--af-border, rgba(255, 255, 255, 0.14));
    }
    .af-dot {
      width: 6px;
      height: 6px;
      border-radius: 999px;
      background: var(--af-accent, #d42675);
    }
    .af-toast[data-tone='good'] .af-dot {
      background: var(--af-success, #4fb477);
    }
    .af-toast[data-tone='bad'] .af-dot {
      background: var(--af-destructive, #e0564f);
    }
    .af-toast[data-tone='info'] .af-dot {
      background: var(--af-muted, #a1a1aa);
    }
    .tw-cat-layer {
      position: fixed;
      inset: 0;
      z-index: 2147483645;
      pointer-events: none;
      overflow: hidden;
    }
    .tw-cat-layer[data-concealed='true'] {
      visibility: hidden !important;
    }
    .tw-cat-instance {
      position: fixed;
      pointer-events: none;
      display: inline-flex;
      align-items: flex-end;
      gap: 4px;
    }
    .tw-cat-stack {
      position: relative;
      width: 78px;
      height: 42px;
      pointer-events: none;
      flex-shrink: 0;
    }
    /* Body mask stops strictly at rect.top (height: 34px from rect.top - 34) so nothing of the head is ever drawn inside the field. */
    .tw-cat-body-mask {
      position: absolute;
      left: 0;
      top: 0;
      width: 78px;
      height: 34px;
      overflow: hidden;
      pointer-events: none;
    }
    /* Paws mask extends 8px lower (height: 42px) so both paws grip the top border. */
    .tw-cat-paws-mask {
      position: absolute;
      left: 0;
      top: 0;
      width: 78px;
      height: 42px;
      overflow: hidden;
      pointer-events: none;
    }
    .tw-cat-body-mover {
      padding-top: 8px;
      transform: translateY(26px);
      transition: transform 180ms cubic-bezier(0.22, 1, 0.36, 1);
      pointer-events: none;
    }
    .tw-cat-paws-mover {
      padding-top: 8px;
      transform: translateY(26px);
      transition: transform 120ms cubic-bezier(0.22, 1, 0.36, 1) 60ms;
      pointer-events: none;
    }
    .tw-cat-instance[data-state='open'] .tw-cat-body-mover,
    .tw-cat-instance[data-state='open'] .tw-cat-paws-mover {
      transform: translateY(0);
    }
    /* Going down: paws let go first (160ms..270ms), then body slides down (190ms..300ms). */
    .tw-cat-instance[data-state='tapping'] .tw-cat-paws-mover {
      transform: translateY(0);
      transition: none;
      animation: tw-cat-exit 110ms ease-in 160ms forwards;
    }
    .tw-cat-instance[data-state='tapping'] .tw-cat-body-mover {
      transform: translateY(0);
      transition: none;
      animation: tw-cat-exit 110ms ease-in 190ms forwards;
    }
    .tw-cat-instance[data-state='tapping'] .tw-cat-paw-right {
      animation: tw-paw-tap 160ms ease-in-out forwards;
    }
    .tw-cat-instance[data-state='tapping'] .tw-cat-chip {
      opacity: 0;
      pointer-events: none;
      transition: opacity 90ms ease-out;
    }
    @keyframes tw-paw-tap {
      0% { transform: translateY(0); }
      40% { transform: translateY(-95px); }
      78% { transform: translateY(48px); }
      100% { transform: translateY(0); }
    }
    @keyframes tw-cat-exit {
      0% { transform: translateY(0); }
      100% { transform: translateY(26px); }
    }
    .tw-cat-svg {
      display: block;
      width: 78px;
      height: 32px;
      overflow: visible;
      pointer-events: none;
      user-select: none;
    }
    .tw-cat-chip {
      pointer-events: auto;
      appearance: none;
      border: 1px solid var(--af-border, rgba(255, 255, 255, 0.24));
      background: var(--af-surface, #18181b);
      color: var(--af-fg, #ededef);
      border-radius: 999px;
      padding: 2px 7px;
      margin-bottom: 10px;
      font: 600 11px/1.2 system-ui, -apple-system, sans-serif;
      cursor: pointer;
      box-shadow: var(--af-shadow, 0 4px 12px rgba(0, 0, 0, 0.35));
      transition: opacity 120ms ease-out;
    }
    .tw-cat-ghost {
      position: fixed;
      box-sizing: border-box;
      pointer-events: none;
      user-select: none;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: rgba(82, 82, 91, 0.72);
    }
    .tw-cat-ghost[data-dark-bg='true'] {
      color: rgba(228, 228, 231, 0.72);
    }
    .tw-cat-ghost[data-multiline='true'] {
      white-space: pre-wrap;
    }
    .tw-cat-warning {
      position: fixed;
      pointer-events: none;
      display: inline-flex;
      align-items: center;
      padding: 3px 8px;
      border-radius: 7px;
      border: 1px solid var(--af-border, rgba(255, 255, 255, 0.2));
      background: var(--af-surface, #18181b);
      color: var(--af-fg, #ededef);
      font: 500 11px/1.3 system-ui, -apple-system, sans-serif;
      box-shadow: var(--af-shadow, 0 6px 18px rgba(0, 0, 0, 0.38));
      white-space: nowrap;
      max-width: 340px;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    @media (prefers-reduced-motion: reduce) {
      .tw-cat-body-mover,
      .tw-cat-paws-mover,
      .tw-cat-instance[data-state='open'] .tw-cat-body-mover,
      .tw-cat-instance[data-state='open'] .tw-cat-paws-mover,
      .tw-cat-instance[data-state='tapping'] .tw-cat-body-mover,
      .tw-cat-instance[data-state='tapping'] .tw-cat-paws-mover,
      .tw-cat-instance[data-state='tapping'] .tw-cat-paw-right,
      .tw-cat-chip {
        transition: none !important;
        animation: none !important;
        transform: none !important;
      }
    }
  `;

  const layer = document.createElement('div');
  layer.className = 'autofill-layer';
  layer.dataset.active = 'false';

  const toast = document.createElement('div');
  toast.className = 'af-toast';
  const toastDot = document.createElement('span');
  toastDot.className = 'af-dot';
  const toastText = document.createElement('span');
  toast.append(toastDot, toastText);

  shadow.append(styleEl, layer, toast);

  let activePlan: AutofillPlan | null = null;
  let activeSource: 'memory' | 'ai' | undefined = undefined;
  let currentTheme: ThemeMode = 'dark';
  let currentAccent: string = DEFAULT_ACCENT;
  let currentLang: UiLanguage = 'en';
  let style: SuggestionStyle = { ...DEFAULT_STYLE };
  let boxes = new Map<number, HTMLDivElement>();
  let boxRefs = new Map<number, { box: HTMLDivElement; ghost: HTMLDivElement | null; pill: HTMLElement | null }>();
  let observer: ResizeObserver | null = null;
  let rafId: number | null = null;
  let flashTimer: number | null = null;
  let toastTimer: number | null = null;
  let busy = false;
  let listenersAttached = false;
  let programmaticWrite = false;

  // Synchronous per-frame list of memory-filled values (override #3: zero race before AI redaction).
  const localFilledMemoryValues: FilledValueRecord[] = [];
  const recordLocalFilledMemoryValues = (records: FilledValueRecord[]): void => {
    for (const rec of records) {
      if (!rec.value.trim()) continue;
      if (localFilledMemoryValues.some((r) => r.category === rec.category && r.value === rec.value)) {
        continue;
      }
      localFilledMemoryValues.push(rec);
    }
  };
  const getLocalFilledMemoryValues = (): FilledValueRecord[] => [...localFilledMemoryValues];
  const clearLocalFilledMemoryValues = (): void => {
    localFilledMemoryValues.length = 0;
  };

  // Lazy single-field cat state (zero DOM nodes created until first match is shown).
  // Each cat has its own element so a tapping cat finishes exiting while the next one enters.
  interface ActiveCatState {
    el: HTMLInputElement | HTMLTextAreaElement;
    match: MemoryMatch;
    selectedIndex: number;
    topDomain: string | null;
    hostEl: Element | null;
    onAutoFilled?: (el: HTMLInputElement | HTMLTextAreaElement, value: string) => void;
    originalPlaceholder: string;
    placeholderCleared: boolean;
    darkFieldBg: boolean;
    instance: HTMLDivElement | null;
    chip: HTMLButtonElement | null;
  }
  interface LastCatUndoState {
    el: HTMLInputElement | HTMLTextAreaElement;
    previousValue: string;
    filledValue: string;
    typedSinceFill: boolean;
  }
  interface LongNoticeState {
    el: HTMLInputElement | HTMLTextAreaElement;
    domain: string | null;
  }
  let catLayer: HTMLDivElement | null = null;
  let catGhost: HTMLDivElement | null = null;
  let catWarning: HTMLDivElement | null = null;
  let activeCat: ActiveCatState | null = null;
  let lastCatUndo: LastCatUndoState | null = null;
  let activeLongNotice: LongNoticeState | null = null;
  const exitingCats = new Map<HTMLDivElement, number>();
  const escSuppressed = new WeakSet<HTMLElement>();

  const ensureCatLayer = (): HTMLDivElement => {
    if (catLayer) return catLayer;
    catLayer = document.createElement('div');
    catLayer.className = 'tw-cat-layer';
    shadow.append(catLayer);
    applyThemeVars(catLayer, currentAccent);
    return catLayer;
  };

  const restoreCatPlaceholder = (state: ActiveCatState | null): void => {
    if (!state || !state.placeholderCleared) return;
    state.placeholderCleared = false;
    if (state.el.isConnected && state.el.placeholder === '') {
      state.el.placeholder = state.originalPlaceholder;
    }
  };

  const hideLongNotice = (): void => {
    activeLongNotice = null;
    if (catWarning) {
      catWarning.remove();
      catWarning = null;
    }
    syncListenerState();
  };

  const positionLongNotice = (): void => {
    if (!activeLongNotice || !activeLongNotice.el.isConnected) {
      hideLongNotice();
      return;
    }
    const layerNode = ensureCatLayer();
    if (!catWarning) {
      catWarning = document.createElement('div');
      catWarning.className = 'tw-cat-warning';
      catWarning.dataset.catWarning = 'true';
      layerNode.append(catWarning);
    }
    catWarning.textContent = activeLongNotice.domain
      ? t(currentLang, 'cat.writtenFor', { domain: activeLongNotice.domain })
      : t(currentLang, 'memory.checkBeforeSending');
    const rect = activeLongNotice.el.getBoundingClientRect();
    const vw = window.innerWidth;
    const left = Math.max(8, Math.min(vw - 348, Math.round(rect.left)));
    const top = rect.top >= 30 ? Math.round(rect.top - 26) : Math.round(rect.bottom + 4);
    catWarning.style.left = `${left}px`;
    catWarning.style.top = `${top}px`;
  };

  const removeActiveCatDom = (state: ActiveCatState | null): void => {
    if (state?.instance) {
      state.instance.remove();
      state.instance = null;
      state.chip = null;
    }
    if (catGhost) {
      catGhost.remove();
      catGhost = null;
    }
  };

  const clearAllExitingCats = (): void => {
    for (const [node, timer] of exitingCats) {
      clearTimeout(timer);
      node.remove();
    }
    exitingCats.clear();
  };

  const hideCat = (restorePlaceholder = true): void => {
    const prev = activeCat;
    activeCat = null;
    if (restorePlaceholder) restoreCatPlaceholder(prev);
    removeActiveCatDom(prev);
    syncListenerState();
  };

  const positionCat = (): void => {
    if (!activeCat) return;
    const cat = activeCat;
    if (!cat.el.isConnected) {
      hideCat(false);
      return;
    }
    const el = cat.el;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    if (rect.width < 2 || rect.height < 2 || rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) {
      removeActiveCatDom(cat);
      return;
    }

    const answer = cat.match.answers[cat.selectedIndex] ?? cat.match.answers[0]!;
    const layerNode = ensureCatLayer();
    applyThemeVars(layerNode, currentAccent);

    const hasChip = cat.match.answers.length > 1;
    const isTiny = rect.width < 100 || rect.height < 18;
    const canShowGhost = rect.width >= 48;

    // Ghost text inside field (never shows two ghost texts since batch mode clears activeCat)
    if (canShowGhost) {
      if (!catGhost) {
        catGhost = document.createElement('div');
        catGhost.className = 'tw-cat-ghost';
        catGhost.dataset.catGhost = 'true';
        layerNode.append(catGhost);
      }
      const layout = computeGhostLayout(el, rect);
      catGhost.dataset.darkBg = String(cat.darkFieldBg);
      const raw = answer.value;
      const preview = isLongAnswer(raw) ? raw.slice(0, 120).replace(/\s+/g, ' ') + '…' : raw;
      applyGhostLayout(catGhost, layout, preview);
    } else if (catGhost) {
      catGhost.remove();
      catGhost = null;
    }

    // Free space checks for the 78×32 drawing (with and without the 1/2 chip).
    // Stay clear of Chrome's autofill popup below the field.
    const roomAbove = rect.top >= 32;
    const sideNeeded = hasChip ? 124 : 84;
    const roomRight = rect.right + sideNeeded <= vw - 6;
    const roomLeft = rect.left - sideNeeded >= 6;
    const canPlaceCat = !isTiny && (roomAbove || roomRight || roomLeft);

    if (!canPlaceCat) {
      if (cat.instance) {
        cat.instance.remove();
        cat.instance = null;
        cat.chip = null;
      }
      return;
    }

    if (!cat.instance) {
      const instance = document.createElement('div');
      instance.className = 'tw-cat-instance';
      instance.dataset.catPeek = 'true';

      const stack = document.createElement('div');
      stack.className = 'tw-cat-stack';

      const bodyMask = document.createElement('div');
      bodyMask.className = 'tw-cat-body-mask';
      const bodyMover = document.createElement('div');
      bodyMover.className = 'tw-cat-body-mover';
      bodyMover.append(createCatBodySvg({ accent: currentAccent }));
      bodyMask.append(bodyMover);

      const pawsMask = document.createElement('div');
      pawsMask.className = 'tw-cat-paws-mask';
      const pawsMover = document.createElement('div');
      pawsMover.className = 'tw-cat-paws-mover';
      pawsMover.append(createCatPawsSvg());
      pawsMask.append(pawsMover);

      stack.append(bodyMask, pawsMask);
      instance.append(stack);

      if (hasChip) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'tw-cat-chip';
        chip.dataset.catChip = 'true';
        chip.addEventListener('mousedown', (event) => {
          // Keep focus inside the input so Chrome dropdown and cat stay stable.
          event.preventDefault();
        });
        chip.addEventListener('click', (event) => {
          if (!event.isTrusted || activeCat !== cat) return;
          event.stopPropagation();
          const total = cat.match.answers.length;
          cat.selectedIndex = (cat.selectedIndex + 1) % total;
          const picked = cat.match.answers[cat.selectedIndex]!;
          if (cat.topDomain) {
            chrome.runtime
              .sendMessage({
                type: 'set-site-preference',
                questionKey: cat.match.questionKey,
                answerId: picked.id,
              } satisfies RuntimeMessage)
              .catch(() => {});
          }
          positionCat();
        });
        cat.chip = chip;
        instance.append(chip);
      }

      cat.instance = instance;
      layerNode.append(instance);
      // Force layout before marking open so the body rises first, then paws land ~60ms later.
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
      if (!reduce) void bodyMover.offsetWidth;
      instance.dataset.state = 'open';
    }

    if (cat.chip) {
      const total = cat.match.answers.length;
      const cur = cat.selectedIndex + 1;
      cat.chip.textContent = `${cur}/${total}`;
      cat.chip.setAttribute(
        'aria-label',
        t(currentLang, 'cat.chipAria', { current: cur, total }),
      );
    }

    // y=714 in viewBox (340..798) is 26px from top of the 32px SVG.
    // Mask has 8px headroom above the SVG (padding-top: 8px) and 2px below (height: 42px).
    // Placing instance top at rect.top - 34 puts y=714 directly on the field's top edge!
    const wrapW = hasChip ? 116 : 78;
    if (roomAbove) {
      const left = Math.max(6, Math.min(vw - wrapW - 6, Math.round(rect.right - wrapW - 4)));
      cat.instance.style.left = `${left}px`;
      cat.instance.style.top = `${Math.round(rect.top - 34)}px`;
    } else if (roomRight) {
      cat.instance.style.left = `${Math.round(rect.right + 6)}px`;
      cat.instance.style.top = `${Math.max(-4, Math.round(rect.top - 6))}px`;
    } else {
      cat.instance.style.left = `${Math.max(4, Math.round(rect.left - wrapW - 6))}px`;
      cat.instance.style.top = `${Math.max(-4, Math.round(rect.top - 6))}px`;
    }
  };

  const writeNativeInputValue = (el: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    programmaticWrite = true;
    try {
      if (setter) setter.call(el, value);
      else el.value = value;
      el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    } finally {
      programmaticWrite = false;
    }
  };

  const applyThemeVars = (el: HTMLElement, accentHex: string): void => {
    const palette = themePalette(accentHex, currentTheme);
    const status = STATUS_TOKENS[currentTheme];
    el.style.setProperty('--af-surface', palette.elevated);
    el.style.setProperty('--af-fg', palette.foreground);
    el.style.setProperty('--af-muted', palette.muted);
    el.style.setProperty('--af-border', palette.borderStrong);
    el.style.setProperty('--af-kbd-border', palette.border);
    el.style.setProperty('--af-kbd-bg', palette.surface);
    el.style.setProperty('--af-shadow', palette.popoverShadow);
    el.style.setProperty('--af-success', status.success);
    el.style.setProperty('--af-success-soft', withAlpha(status.success, currentTheme === 'light' ? 0.14 : 0.16));
    el.style.setProperty('--af-destructive', status.destructive);
    el.style.setProperty('--af-accent', palette.accent);
    el.style.setProperty('--af-accent-ink', palette.accentInk);
  };

  const applyLayerStyle = (): void => {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(style.overlayOpacity) ? style.overlayOpacity : 0.85));
    const accentHex = normalizeHex(style.accent) ?? currentAccent;
    applyThemeVars(layer, accentHex);
    layer.style.opacity = String(clamped);
    layer.style.visibility = clamped <= 0 ? 'hidden' : 'visible';
  };

  const setTheme = (theme: ThemeMode, accent: string): void => {
    currentTheme = theme;
    currentAccent = normalizeHex(accent) ?? DEFAULT_ACCENT;
    applyLayerStyle();
    applyThemeVars(toast, currentAccent);
    if (catLayer) applyThemeVars(catLayer, currentAccent);
  };

  const setLanguage = (lang: UiLanguage): void => {
    currentLang = lang;
    if (activeCat) positionCat();
    if (activeLongNotice) positionLongNotice();
  };

  const isFieldEmpty = (el: HTMLElement): boolean => {
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      // avoid colliding with a native placeholder text; the badge still shows the suggestion.
      if (el.placeholder.trim().length > 0 && activeCat?.el !== el) return false;
      return el.value.trim().length === 0;
    }
    if (el.isContentEditable || el.getAttribute('role') === 'textbox') {
      return (el.innerText || el.textContent || '').trim().length === 0;
    }
    return false;
  };

  const canRenderGhost = (el: HTMLElement): boolean => {
    if (el instanceof HTMLTextAreaElement) return true;
    if (el instanceof HTMLInputElement) {
      const type = el.type.toLowerCase();
      return !['radio', 'checkbox', 'range', 'date', 'time', 'datetime-local', 'month', 'week', 'color'].includes(type);
    }
    return el.isContentEditable || el.getAttribute('role') === 'textbox';
  };

  const readTargetRadius = (el: Element): string => {
    if (!(el instanceof HTMLElement)) return '6px';
    const cs = (el.ownerDocument.defaultView ?? window).getComputedStyle(el);
    if (el instanceof HTMLInputElement && el.type.toLowerCase() === 'radio') return '9999px';
    const m = /^(\d+(?:\.\d+)?)px/.exec(cs.borderTopLeftRadius);
    if (!m) return '6px';
    const px = Number.parseFloat(m[1]!);
    return Number.isFinite(px) && px > 0 ? `${Math.min(18, Math.round(px + 2))}px` : '6px';
  };

  /**
   * Read-Then-Write batched reposition so scrolling a 40+ field full-page plan
   * triggers ONE layout pass instead of N forced synchronous reflows per frame.
   */
  const reposition = (): void => {
    rafId = null;
    if (!activePlan) return;
    const focused = deepActiveElement();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    interface BoxWritePlan {
      box: HTMLDivElement;
      ghost: HTMLDivElement | null;
      pill: HTMLElement | null;
      visible: boolean;
      left: number;
      top: number;
      width: number;
      height: number;
      borderRadius: string;
      focused: boolean;
      ghostText: string | null;
      ghostLayout: GhostLayout | null;
      pillW: number;
      pillH: number;
      smallControl: boolean;
    }

    // Pass 1 (READ ONLY — zero DOM style writes):
    const plans: BoxWritePlan[] = [];
    for (const action of activePlan.actions) {
      const refs = boxRefs.get(action.index);
      if (!refs) continue;
      const resolved = resolveActionElement(activePlan.snapshotId, action);
      if (!resolved) {
        plans.push({
          ...refs,
          visible: false,
          left: 0,
          top: 0,
          width: 0,
          height: 0,
          borderRadius: '6px',
          focused: false,
          ghostText: null,
          ghostLayout: null,
          pillW: 0,
          pillH: 0,
          smallControl: false,
        });
        continue;
      }

      const rect = getVisualRect(resolved);
      if (
        rect.width < 2 ||
        rect.height < 2 ||
        rect.bottom < 0 ||
        rect.top > vh ||
        rect.right < 0 ||
        rect.left > vw
      ) {
        plans.push({
          ...refs,
          visible: false,
          left: 0,
          top: 0,
          width: 0,
          height: 0,
          borderRadius: '6px',
          focused: false,
          ghostText: null,
          ghostLayout: null,
          pillW: 0,
          pillH: 0,
          smallControl: false,
        });
        continue;
      }

      const pad = 3;
      const rawText = (action.value ?? '').trim();
      const showGhost =
        Boolean(refs.ghost) &&
        action.op === 'fill' &&
        rawText.length > 0 &&
        canRenderGhost(resolved.element) &&
        isFieldEmpty(resolved.element);
      const ghostLayout = showGhost ? computeGhostLayout(resolved.element, rect) : null;
      const pillW = refs.pill ? Math.min(260, Math.max(88, refs.pill.offsetWidth || 140)) : 0;
      const pillH = refs.pill ? Math.max(20, refs.pill.offsetHeight || 20) : 0;

      plans.push({
        ...refs,
        visible: true,
        left: Math.round(rect.left - pad),
        top: Math.round(rect.top - pad),
        width: Math.round(rect.width + pad * 2),
        height: Math.round(rect.height + pad * 2),
        borderRadius: readTargetRadius(resolved.visualTarget),
        focused: matchesActiveElement(focused, resolved),
        ghostText: showGhost ? rawText : null,
        ghostLayout,
        pillW,
        pillH,
        smallControl: rect.width < 44,
      });
    }

    // Pass 2 (WRITE ONLY — zero layout reads):
    const placedPills: { left: number; top: number; right: number; bottom: number }[] = [];
    const overlapsExisting = (l: number, t: number, r: number, b: number): boolean =>
      placedPills.some((p) => l < p.right + 4 && r > p.left - 4 && t < p.bottom + 2 && b > p.top - 2);

    for (const item of plans) {
      if (!item.visible) {
        item.box.style.display = 'none';
        continue;
      }

      item.box.style.display = 'block';
      item.box.style.left = `${item.left}px`;
      item.box.style.top = `${item.top}px`;
      item.box.style.width = `${item.width}px`;
      item.box.style.height = `${item.height}px`;
      item.box.style.borderRadius = item.borderRadius;
      item.box.dataset.focused = String(item.focused);

      if (item.ghost) {
        if (item.ghostText && item.ghostLayout) {
          item.ghost.style.display = 'block';
          applyGhostLayout(item.ghost, item.ghostLayout, item.ghostText);
        } else {
          item.ghost.style.display = 'none';
        }
      }

      if (item.pill) {
        const { left: boxLeft, top: boxTop, width: boxWidth, height: boxHeight, pillW, pillH } = item;
        const canInlineRight = boxLeft + boxWidth + 6 + pillW <= vw - 6;

        let pos: 'top-right' | 'top-left' | 'inline-right' | 'below' = 'top-right';
        let pl = boxLeft + boxWidth - pillW;
        let pt = boxTop - 22;

        if (item.smallControl && canInlineRight) {
          pos = 'inline-right';
          pl = boxLeft + boxWidth + 6;
          pt = boxTop + Math.round((boxHeight - pillH) / 2);
        } else {
          const preferTopLeft = boxLeft + boxWidth - pillW < 8;
          const topX = preferTopLeft ? boxLeft : boxLeft + boxWidth - pillW;
          const topY = boxTop - 22;
          const topFits = topY >= 4 && !overlapsExisting(topX, topY, topX + pillW, topY + pillH);

          if (topFits) {
            pos = preferTopLeft ? 'top-left' : 'top-right';
            pl = topX;
            pt = topY;
          } else if (canInlineRight) {
            pos = 'inline-right';
            pl = boxLeft + boxWidth + 6;
            pt = boxTop + Math.round((boxHeight - pillH) / 2);
          } else {
            pos = 'below';
            pl = boxLeft;
            pt = boxTop + boxHeight + 4;
          }
        }

        item.pill.dataset.pos = pos;
        placedPills.push({ left: pl, top: pt, right: pl + pillW, bottom: pt + pillH });
      }
    }
  };

  const scheduleReposition = (): void => {
    if (rafId !== null) return;
    rafId = requestAnimationFrame(() => {
      reposition();
      if (activeCat) positionCat();
      if (activeLongNotice) positionLongNotice();
    });
  };

  const acceptFromTab = async (): Promise<void> => {
    if (!activePlan || busy) return;
    busy = true;
    try {
      const currentPlan = activePlan;
      const focused = deepActiveElement();
      let focusedIndex: number | null = null;
      for (const action of currentPlan.actions) {
        const resolved = resolveActionElement(currentPlan.snapshotId, action);
        if (resolved && matchesActiveElement(focused, resolved)) {
          focusedIndex = action.index;
          break;
        }
      }

      const { batch, remaining: remainingActions } = selectNextTabBatch(
        currentPlan.actions,
        focusedIndex,
      );
      const result: AutofillResult = await executeAutofillActions(
        { snapshotId: currentPlan.snapshotId, actions: batch },
        { hostEl: shadow.host },
      );

      const remainingPlan: AutofillPlan | null = remainingActions.length
        ? { snapshotId: currentPlan.snapshotId, actions: remainingActions }
        : null;

      result.remainingCount = remainingActions.length;

      const appliedIndices = result.outcomes
        .filter((o) => o.status === 'applied')
        .map((o) => o.index);
      const appliedSet = new Set(appliedIndices);
      const appliedFills = batch
        .filter((a) => a.op === 'fill' && appliedSet.has(a.index) && (a.value ?? '').trim())
        .map((a) => ({ label: a.label ?? '', value: (a.value ?? '').trim() }));
      const sourceForReport = activeSource;

      // Override #3: record memory-filled values synchronously before any async messaging.
      if (sourceForReport === 'memory' && appliedFills.length > 0) {
        recordLocalFilledMemoryValues(
          appliedFills.map((f) => {
            const scope = detectPersonScope(f.label);
            const qKey = questionKeyForLabel(f.label, scope) ?? `${scope}:other`;
            return { value: f.value, category: slotCategoryForKey(qKey, f.value) };
          }),
        );
      }

      const filledLong =
        sourceForReport === 'memory' &&
        appliedFills.some((f) => isLongAnswer(f.value));

      if (remainingPlan) {
        setSuggestions(remainingPlan, style, { source: sourceForReport });
        if (!filledLong) {
          // advance focus to the next suggested element for smooth Cursor-Tab stepping.
          const nextAction = remainingPlan.actions[0]!;
          const nextResolved = resolveActionElement(remainingPlan.snapshotId, nextAction);
          if (nextAction.op === 'click') {
            window.setTimeout(() => {
              const liveNext = resolveActionElement(remainingPlan.snapshotId, nextAction);
              liveNext?.element.focus({ preventScroll: false });
              scheduleReposition();
            }, 120);
          } else {
            nextResolved?.element.focus({ preventScroll: false });
          }
        }
      } else {
        clear();
        if (appliedIndices.length > 0) {
          flashApplied(currentPlan.snapshotId, appliedIndices);
        }
      }

      chrome.runtime
        .sendMessage({
          type: 'autofill-applied',
          result,
          remainingPlan,
          ...(sourceForReport ? { source: sourceForReport } : {}),
          ...(appliedFills.length > 0 ? { appliedFills } : {}),
        } satisfies RuntimeMessage)
        .catch(() => {});
    } finally {
      busy = false;
    }
  };

  const onInputEvent = (event: Event): void => {
    if (programmaticWrite) return;
    if (activeCat && event.target === activeCat.el) {
      // First typed character hides the cat immediately and restores placeholder.
      hideCat(true);
    }
    if (lastCatUndo) {
      lastCatUndo.typedSinceFill = true;
    }
    if (activeLongNotice && event.target === activeLongNotice.el) {
      hideLongNotice();
    }
    scheduleReposition();
  };

  const onFocusOutEvent = (event: FocusEvent): void => {
    if (activeCat && event.target === activeCat.el) {
      const next = event.relatedTarget;
      // Ignore focus shift onto our own shadow chip (handled by mousedown preventDefault).
      if (next && shadow.contains(next as Node)) return;
      hideCat(true);
    }
    if (activeLongNotice && event.target === activeLongNotice.el) {
      hideLongNotice();
    }
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!event.isTrusted) return;
    if (!chrome?.runtime?.id) {
      clear();
      hideCat(true);
      hideLongNotice();
      return;
    }

    // Smart Ctrl+Z / Cmd+Z: only when nothing was typed since the last cat Tab fill.
    const isUndo =
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === 'z';
    if (isUndo && lastCatUndo && !lastCatUndo.typedSinceFill) {
      const target = lastCatUndo.el;
      if (target.isConnected && target.value === lastCatUndo.filledValue) {
        event.preventDefault();
        event.stopImmediatePropagation();
        writeNativeInputValue(target, lastCatUndo.previousValue);
        lastCatUndo = null;
        hideLongNotice();
        target.focus({ preventScroll: false });
        syncListenerState();
        return;
      }
      lastCatUndo = null;
      syncListenerState();
    }

    // Override #1: single owner for Tab & Esc. Batch plan takes precedence over single-field cat.
    if (activePlan && style.tabToAccept) {
      const dismissBinding = style.dismissShortcut ?? DEFAULT_SHORTCUTS.dismissSuggestion;
      if (dismissBinding && matchesShortcut(event, dismissBinding)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        clear();
        chrome.runtime.sendMessage({ type: 'suggestions-dismissed' } satisfies RuntimeMessage).catch(() => {});
        return;
      }

      const acceptBinding = style.acceptShortcut ?? DEFAULT_SHORTCUTS.acceptSuggestion;
      if (acceptBinding && matchesShortcut(event, acceptBinding)) {
        // let the user navigate normally inside tabwhisker's own iframe.
        const host = shadow.host;
        if (document.activeElement === host) return;

        event.preventDefault();
        event.stopImmediatePropagation();
        void acceptFromTab();
      }
      return;
    }

    if (!activeCat) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      escSuppressed.add(activeCat.el);
      hideCat(true);
      return;
    }

    if (event.key === 'Tab') {
      if (event.shiftKey) {
        // Shift+Tab moves backward without filling.
        hideCat(true);
        return;
      }
      if (event.ctrlKey || event.altKey || event.metaKey) return;

      const cat = activeCat;
      const el = cat.el;
      if (!el.isConnected || el.value.trim().length > 0) {
        hideCat(true);
        return;
      }
      const liveSection = readFieldSectionHeading(el, cat.hostEl?.id || 'tabwhisker-host');
      if (
        isSensitiveField(extractSafetyMeta(el, undefined, liveSection)) ||
        hasCardFieldInScope(el, cat.hostEl, cat.hostEl?.id || 'tabwhisker-host') ||
        !isElementVisiblyFillableDom(el, cat.hostEl)
      ) {
        hideCat(true);
        return;
      }

      const picked = cat.match.answers[cat.selectedIndex] ?? cat.match.answers[0]!;
      const value = picked.value;
      const isLong = isLongAnswer(value);
      const qKey = cat.match.questionKey;
      const rec: FilledValueRecord = {
        value,
        category: slotCategoryForKey(qKey, value),
      };

      // Override #2: on long answers (>100 chars) block Tab and stay in field.
      // On short answers let the browser move focus naturally (do NOT preventDefault!).
      if (isLong) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }

      restoreCatPlaceholder(cat);
      writeNativeInputValue(el, value);
      cat.onAutoFilled?.(el, value);

      // Override #3: record filled value synchronously BEFORE any async IPC.
      recordLocalFilledMemoryValues([rec]);
      chrome.runtime
        .sendMessage({ type: 'record-filled-values', memory: [rec] } satisfies RuntimeMessage)
        .catch(() => {});

      if (cat.topDomain && cat.match.answers.length > 1) {
        chrome.runtime
          .sendMessage({
            type: 'set-site-preference',
            questionKey: qKey,
            answerId: picked.id,
          } satisfies RuntimeMessage)
          .catch(() => {});
      }

      lastCatUndo = {
        el,
        previousValue: '',
        filledValue: value,
        typedSinceFill: false,
      };

      // Detach this cat instance so its tap (160ms) + slide-down exit (140ms) finishes
      // independently even when the next field immediately slides up its own cat!
      const exitingInstance = cat.instance;
      cat.instance = null;
      cat.chip = null;
      activeCat = null;
      if (catGhost) {
        catGhost.remove();
        catGhost = null;
      }
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
      if (reduce || !exitingInstance) {
        exitingInstance?.remove();
      } else {
        exitingInstance.dataset.state = 'tapping';
        const timer = window.setTimeout(() => {
          exitingCats.delete(exitingInstance);
          exitingInstance.remove();
        }, 340);
        exitingCats.set(exitingInstance, timer);
      }

      if (isLong) {
        activeLongNotice = {
          el,
          domain: picked.sourceDomain ?? cat.match.sourceDomain ?? null,
        };
        positionLongNotice();
      } else {
        hideLongNotice();
      }
      syncListenerState();
    }
  };

  const hasAnyActiveState = (): boolean =>
    activePlan !== null ||
    activeCat !== null ||
    lastCatUndo !== null ||
    activeLongNotice !== null;

  const attachListeners = (): void => {
    if (listenersAttached) return;
    listenersAttached = true;
    window.addEventListener('scroll', scheduleReposition, { capture: true, passive: true });
    window.addEventListener('resize', scheduleReposition, { passive: true });
    document.addEventListener('focusin', scheduleReposition, { capture: true, passive: true });
    document.addEventListener('focusout', onFocusOutEvent, { capture: true, passive: true });
    document.addEventListener('input', onInputEvent, { capture: true, passive: true });
    window.addEventListener('keydown', onKeyDown, true);
  };

  const detachListeners = (): void => {
    if (!listenersAttached) return;
    listenersAttached = false;
    window.removeEventListener('scroll', scheduleReposition, { capture: true });
    window.removeEventListener('resize', scheduleReposition);
    document.removeEventListener('focusin', scheduleReposition, { capture: true });
    document.removeEventListener('focusout', onFocusOutEvent, { capture: true });
    document.removeEventListener('input', onInputEvent, { capture: true });
    window.removeEventListener('keydown', onKeyDown, true);
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    observer?.disconnect();
    observer = null;
  };

  const syncListenerState = (): void => {
    if (hasAnyActiveState()) attachListeners();
    else detachListeners();
  };

  const showCatMatch = (
    el: HTMLInputElement | HTMLTextAreaElement,
    match: MemoryMatch,
    options: CatShowOptions,
  ): void => {
    // Override #1: never show cat ghost text on top of an active batch plan.
    if (activePlan !== null) return;
    if (escSuppressed.has(el)) return;
    if (!el.isConnected || el.value.trim().length > 0) return;
    hideCat(true);
    currentLang = options.lang;

    const originalPlaceholder = el.placeholder;
    const placeholderCleared = originalPlaceholder.length > 0;
    if (placeholderCleared) {
      el.placeholder = '';
    }

    // Keep needsLightCatOutline only for grey-text readability inside the field.
    const fieldBgColors = collectAncestorBgColors(el, true);

    activeCat = {
      el,
      match,
      selectedIndex: match.selectedIndex,
      topDomain: options.topDomain,
      hostEl: options.hostEl,
      onAutoFilled: options.onAutoFilled,
      originalPlaceholder,
      placeholderCleared,
      darkFieldBg: needsLightCatOutline(fieldBgColors),
      instance: null,
      chip: null,
    };
    attachListeners();
    positionCat();
  };

  const clear = (): void => {
    activePlan = null;
    activeSource = undefined;
    lastCatUndo = null;
    hideCat(true);
    hideLongNotice();
    clearAllExitingCats();
    if (flashTimer !== null) {
      clearTimeout(flashTimer);
      flashTimer = null;
    }
    boxes.clear();
    boxRefs.clear();
    layer.replaceChildren();
    layer.dataset.active = 'false';
    observer?.disconnect();
    observer = null;
    syncListenerState();
  };

  const setSuggestions = (
    plan: AutofillPlan,
    nextStyle: SuggestionStyle,
    options?: { focusFirst?: boolean; source?: 'memory' | 'ai' },
  ): void => {
    clear();
    style = { ...nextStyle };
    applyLayerStyle();

    if (!plan.actions.length) return;
    activePlan = plan;
    activeSource = options?.source;
    layer.dataset.active = 'true';

    observer = new ResizeObserver(() => scheduleReposition());

    let firstResolved: ResolvedElement | null = null;
    plan.actions.forEach((action, order) => {
      const resolved = resolveActionElement(plan.snapshotId, action);
      if (!resolved) return;
      if (!firstResolved) firstResolved = resolved;

      const box = document.createElement('div');
      box.className = 'af-box';
      box.dataset.index = String(action.index);

      const ghost = document.createElement('div');
      ghost.className = 'af-ghost';

      const pill = document.createElement('div');
      pill.className = 'af-pill';

      const num = document.createElement('span');
      num.className = 'af-num';
      num.textContent = String(order + 1);

      const label = document.createElement('span');
      label.textContent = describeAction(action);

      pill.append(num, label);

      if (style.tabToAccept && order === 0) {
        const acceptLabel = formatShortcutDisplay(
          style.acceptShortcut ?? DEFAULT_SHORTCUTS.acceptSuggestion,
        );
        if (acceptLabel !== 'not set') {
          const kbd = document.createElement('span');
          kbd.className = 'af-kbd';
          kbd.textContent = acceptLabel;
          pill.append(kbd);
        }
      }

      box.append(ghost, pill);
      layer.append(box);
      boxes.set(action.index, box);
      boxRefs.set(action.index, { box, ghost, pill });
      observer?.observe(resolved.visualTarget);
    });

    if (boxes.size === 0) {
      clear();
      return;
    }

    attachListeners();
    if (options?.focusFirst && style.tabToAccept && firstResolved) {
      (firstResolved as ResolvedElement).element.focus({ preventScroll: true });
    }
    reposition();
  };

  const updateStyle = (nextStyle: SuggestionStyle): void => {
    const labelChanged =
      style.tabToAccept !== nextStyle.tabToAccept ||
      style.acceptShortcut !== nextStyle.acceptShortcut;
    style = { ...nextStyle };
    applyLayerStyle();
    if (labelChanged && activePlan) {
      setSuggestions(activePlan, style, { source: activeSource });
    }
  };

  const setConcealed = (concealed: boolean): void => {
    if (concealed) {
      layer.dataset.concealed = 'true';
      toast.dataset.concealed = 'true';
      if (catLayer) catLayer.dataset.concealed = 'true';
    } else {
      delete layer.dataset.concealed;
      delete toast.dataset.concealed;
      if (catLayer) delete catLayer.dataset.concealed;
    }
  };

  const hideStatus = (): void => {
    if (toastTimer !== null) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    delete toast.dataset.visible;
  };

  const showStatus = (
    text: string,
    tone: 'busy' | 'good' | 'bad' | 'info',
    overlayOpacity: number,
    accent: string,
    enabled = true,
  ): void => {
    if (toastTimer !== null) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    if (!enabled) {
      delete toast.dataset.visible;
      return;
    }
    const clamped = Math.max(0, Math.min(1, Number.isFinite(overlayOpacity) ? overlayOpacity : 0.85));
    // keep busy/good toasts invisible at 0% transparent opacity, but surface
    // errors and neutral notices briefly so failures/availability notes are visible.
    const effectiveOpacity =
      tone === 'bad' || tone === 'info' ? Math.max(clamped, 0.92) : clamped;
    if (effectiveOpacity <= 0 || !text.trim()) {
      delete toast.dataset.visible;
      return;
    }
    applyThemeVars(toast, normalizeHex(accent) ?? currentAccent);
    toast.style.opacity = String(effectiveOpacity);
    toast.dataset.tone = tone;
    toastText.textContent = text;
    toast.dataset.visible = 'true';

    if (tone !== 'busy') {
      toastTimer = window.setTimeout(() => {
        toastTimer = null;
        delete toast.dataset.visible;
      }, 2600);
    }
  };

  const flashApplied = (snapshotId: string, indices: number[]): void => {
    if (style.overlayOpacity <= 0 || !indices.length) return;
    if (flashTimer !== null) clearTimeout(flashTimer);
    layer.replaceChildren();
    applyLayerStyle();
    layer.dataset.active = 'true';

    for (const index of indices) {
      const resolved = resolveSnapshotElement(snapshotId, index);
      if (!resolved) continue;
      const rect = getVisualRect(resolved);
      const box = document.createElement('div');
      box.className = 'af-box';
      box.dataset.flash = 'true';
      box.style.left = `${Math.round(rect.left - 3)}px`;
      box.style.top = `${Math.round(rect.top - 3)}px`;
      box.style.width = `${Math.round(rect.width + 6)}px`;
      box.style.height = `${Math.round(rect.height + 6)}px`;
      layer.append(box);
    }

    flashTimer = window.setTimeout(() => {
      flashTimer = null;
      if (!activePlan) {
        layer.replaceChildren();
        layer.dataset.active = 'false';
      }
    }, 850);
  };

  const dismissCurrent = (): void => {
    if (!activePlan) return;
    clear();
    chrome.runtime.sendMessage({ type: 'suggestions-dismissed' } satisfies RuntimeMessage).catch(() => {});
  };

  return {
    setSuggestions,
    showCatMatch,
    hideCat,
    isCatSuppressed: (el: HTMLElement) => escSuppressed.has(el),
    setLanguage,
    getLocalFilledMemoryValues,
    recordLocalFilledMemoryValues,
    clearLocalFilledMemoryValues,
    updateStyle,
    setTheme,
    clear,
    setConcealed,
    flashApplied,
    showStatus,
    hideStatus,
    acceptCurrent: acceptFromTab,
    dismissCurrent,
    hasActiveSuggestions: () => activePlan !== null,
    hasActiveCat: () => activeCat !== null,
  };
}
