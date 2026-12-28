// Page overlay rendered inside tabwhisker's closed shadow root:
// - exact maquette look & timings for cats (.tw-cat-instance), grey text (.tw-ghost),
//   key chips (.tw-key), 3-key line (.tw-line), hint card (.tw-hint), and big cat (.tw-big)
// - army of cats for memory & AI plans (text fields get cats, selects/radios/checkboxes get
//   clear borders + chip without numbers)
// - single-field cat, cookie banner knock-down, proactive form hint, and toast status.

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
  catSparksColor,
  computeWaveStep,
  createAltCGate,
  DEFAULT_SHORTCUTS,
  formatKeyLabel,
  matchesShortcut,
} from '~/shared/shortcuts';
import {
  commitUndoRecords,
  executeAutofillActions,
  executeOneUndoableAction,
  executeOneUndoableFillSync,
  type UndoRecord,
} from './autofill-exec';
import { createCatBodySvg, createCatPawsSvg } from './cat-svg';
import { isBannerStillPresent, type FoundCookieBanner } from './cookie-banner';
import { computeBannerHintPosition, isConsentAcceptCheckboxLabel, type HintRect } from './cookie-banner-rules';
import { ensureHostFontLoaded } from './host-font';
import {
  collectAncestorBgColors,
  extractSafetyMeta,
  findAssociatedLabel,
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

export interface BannerProposalOptions {
  lang: UiLanguage;
  catActionShortcut: string;
  onDismiss?: () => void;
  onGone?: () => void;
}

export interface ProactiveHintOptions {
  lang: UiLanguage;
  catActionShortcut: string;
  windowRect?: DOMRect | null;
  getWindowRect?: () => {
    left: number;
    right: number;
    top: number;
    bottom: number;
    width: number;
    height: number;
  } | null;
  onAction?: () => void;
  onDismiss?: () => void;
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
  setAutoFilledHook(fn: ((el: HTMLElement, value: string) => void) | null): void;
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
  confirmAll(fromKey?: boolean): Promise<{ handled: boolean; blockedByCooldown?: boolean }>;
  editFocusedSuggestion(): boolean;
  dismissCurrent(): void;
  showBannerProposal(banner: FoundCookieBanner, options: BannerProposalOptions): void;
  hasBannerProposal(): boolean;
  knockBanner(): Promise<boolean>;
  hideBannerProposal(): void;
  showProactiveHint(count: number, options: ProactiveHintOptions): void;
  repositionProactiveHint(): void;
  hideProactiveHint(): void;
  hasProactiveHint(): boolean;
  pulseHintDown(): void;
  hasActiveSuggestions(): boolean;
  hasActiveCat(): boolean;
  isConfirmingWave(): boolean;
}

const DEFAULT_STYLE: SuggestionStyle = {
  overlayOpacity: 0.85,
  tabToAccept: true,
  accent: DEFAULT_ACCENT,
  acceptShortcut: DEFAULT_SHORTCUTS.acceptSuggestion,
  catActionShortcut: DEFAULT_SHORTCUTS.catAction,
  editSuggestionShortcut: DEFAULT_SHORTCUTS.editSuggestion,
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

function isTextCatAction(action: AutofillAction, el: HTMLElement): boolean {
  if (action.op !== 'fill') return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) {
    const type = (el.type || '').toLowerCase();
    return !['radio', 'checkbox', 'range', 'date', 'time', 'datetime-local', 'month', 'week', 'color', 'hidden', 'submit', 'button', 'reset', 'file'].includes(type);
  }
  return el.isContentEditable || el.getAttribute('role') === 'textbox';
}

function isPageBackgroundDark(el: HTMLElement | null = null): boolean {
  const target = el ?? document.body ?? document.documentElement;
  if (!target) return false;
  const colors = collectAncestorBgColors(target, true);
  // Default to light (false) when every ancestor is transparent, matching browser canvas.
  for (const raw of colors) {
    if (!raw) continue;
    const s = raw.trim().toLowerCase();
    if (!s || s === 'transparent') continue;
    const alphaMatch = /(?:,\s*([0-9.]+)\s*\)|\/\s*([0-9.]+)(%?)\s*\))$/.exec(s);
    if (alphaMatch) {
      const a = Number.parseFloat(alphaMatch[1] ?? alphaMatch[2] ?? '1');
      const alpha = alphaMatch[3] === '%' ? a / 100 : a;
      if (Number.isFinite(alpha) && alpha < 0.5) continue;
    }
    return needsLightCatOutline([raw]);
  }
  return false;
}

function readActionFullLabel(action: AutofillAction, el: HTMLElement): string {
  const assoc = findAssociatedLabel(el);
  const parts = [
    action.label,
    el.getAttribute('aria-label'),
    assoc?.innerText || assoc?.textContent,
    el.getAttribute('name'),
    el.id,
  ];
  return parts.filter(Boolean).join(' ');
}

function isSpaceBelowFieldFree(el: HTMLElement, hostEl: Element | null): boolean {
  const rect = el.getBoundingClientRect();
  const vh = window.innerHeight;
  if (vh - rect.bottom < 46) return false;

  const bandTop = rect.bottom + 1;
  const bandBottom = rect.bottom + 40;
  const ownLabel = el.closest('label') ?? findAssociatedLabel(el);

  // Sample points under the field via elementsFromPoint to catch text, buttons, labels, and other controls.
  const xs = [
    rect.left + 8,
    rect.left + rect.width * 0.33,
    rect.left + rect.width * 0.66,
    rect.right - 8,
  ].filter((x) => x >= 0 && x <= window.innerWidth);
  const ys = [rect.bottom + 14, rect.bottom + 28, rect.bottom + 36].filter(
    (y) => y >= 0 && y <= vh,
  );

  for (const x of xs) {
    for (const y of ys) {
      let stack: Element[] = [];
      try {
        stack = document.elementsFromPoint(x, y);
      } catch {
        continue;
      }
      for (const hit of stack) {
        if (hit === el || hit === document.documentElement || hit === document.body) continue;
        if (hostEl && (hit === hostEl || hostEl.contains(hit))) continue;
        if (ownLabel && hit === ownLabel) continue;
        const tag = hit.tagName;
        if (tag === 'FORM' || tag === 'MAIN' || tag === 'SECTION' || tag === 'ARTICLE' || tag === 'FIELDSET') {
          continue;
        }
        // Generic container wrapping the field itself (e.g. grid wrapper) isn't an obstruction.
        if (hit.contains(el)) continue;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'LABEL' || tag === 'A') {
          return false;
        }
        const hr = hit.getBoundingClientRect();
        if (hr.height > 0 && hr.top >= bandTop - 2 && hr.top < bandBottom) {
          const text = (hit.textContent ?? '').trim();
          if (text.length > 0 || hr.height <= 64) return false;
        }
      }
    }
  }
  return true;
}

function rectsOverlap(
  a: { left: number; top: number; right: number; bottom: number },
  b: { left: number; top: number; right: number; bottom: number },
  pad = 4,
): boolean {
  return a.left < b.right + pad && a.right > b.left - pad && a.top < b.bottom + pad && a.bottom > b.top - pad;
}

function doesRectCoverPageControl(
  candidate: { left: number; top: number; right: number; bottom: number },
  hostEl: Element | null,
): boolean {
  for (const node of document.querySelectorAll(
    'button, [role="button"], input, textarea, select, [contenteditable="true"], [contenteditable=""], a[role="button"]',
  )) {
    if (!(node instanceof HTMLElement)) continue;
    if (hostEl && (node === hostEl || hostEl.contains(node))) continue;
    if (node instanceof HTMLInputElement && (node.type || '').trim().toLowerCase() === 'hidden') {
      continue;
    }
    const cs = window.getComputedStyle(node);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number.parseFloat(cs.opacity) <= 0.05) {
      continue;
    }
    const r = node.getBoundingClientRect();
    if (r.width < 12 || r.height < 12) continue;
    if (rectsOverlap(candidate, r, 4)) return true;
  }
  return false;
}

function prefersReducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

const delay = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

export function createAutofillOverlay(shadow: ShadowRoot): AutofillOverlayController {
  const styleEl = document.createElement('style');
  styleEl.textContent = `
    .autofill-layer {
      position: fixed;
      inset: 0;
      z-index: 2147483645;
      pointer-events: none;
      overflow: hidden;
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
    .af-pill[data-pos='top-left'] { left: -1px; right: auto; top: -22px; }
    .af-pill[data-pos='inline-right'] { left: calc(100% + 6px); right: auto; top: 50%; transform: translateY(-50%); }
    .af-pill[data-pos='below'] { left: -1px; right: auto; top: calc(100% + 4px); }

    .af-toast {
      position: fixed;
      right: 16px;
      bottom: 16px;
      z-index: 2147483646;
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
    .af-toast[data-visible='true'] { display: inline-flex; }
    .af-toast[data-concealed='true'] { visibility: hidden !important; }
    .af-toast[data-tone='good'] { border-color: var(--af-success, #4fb477); }
    .af-toast[data-tone='bad'] { border-color: var(--af-destructive, #e0564f); }
    .af-toast[data-tone='info'] { border-color: var(--af-border, rgba(255, 255, 255, 0.14)); }
    .af-dot { width: 6px; height: 6px; border-radius: 999px; background: var(--af-accent, #d42675); }
    .af-toast[data-tone='good'] .af-dot { background: var(--af-success, #4fb477); }
    .af-toast[data-tone='bad'] .af-dot { background: var(--af-destructive, #e0564f); }
    .af-toast[data-tone='info'] .af-dot { background: var(--af-muted, #a1a1aa); }

    /* ---------- tabwhisker: matched exactly to .scratch/ui/maquette.html ---------- */
    .tw-cat-layer {
      position: fixed;
      inset: 0;
      z-index: 2147483645;
      pointer-events: none;
      overflow: hidden;
    }
    .tw-cat-layer[data-concealed='true'] { visibility: hidden !important; }

    /* the cat on a field: 78 x 32, right edge 9px from the field's right edge, paws over the border */
    .tw-cat-instance {
      position: fixed;
      width: 78px;
      height: 42px;
      pointer-events: none;
      line-height: 0;
      z-index: 3;
    }
    .tw-cat-instance[data-has-chip='true'] {
      width: auto;
      display: inline-flex;
      align-items: flex-end;
      gap: 4px;
    }
    .tw-cat-stack {
      position: relative;
      width: 78px;
      height: 42px;
      flex-shrink: 0;
      pointer-events: none;
    }
    .tw-cat-body-mask {
      position: absolute;
      inset: 0 0 8px;
      overflow: hidden;
      pointer-events: none;
    }
    .tw-cat-paws-mask {
      position: absolute;
      inset: 0;
      overflow: hidden;
      pointer-events: none;
    }
    .tw-cat-body-mover,
    .tw-cat-paws-mover {
      padding-top: 8px;
      transform: translateY(34px);
      pointer-events: none;
    }
    .tw-cat-instance[data-state='open'] .tw-cat-body-mover {
      transform: none;
      transition: transform .18s cubic-bezier(.22,1,.36,1);
    }
    .tw-cat-instance[data-state='open'] .tw-cat-paws-mover {
      transform: none;
      transition: transform .12s cubic-bezier(.22,1,.36,1) .06s;
    }
    .tw-cat-instance[data-state='instant'] .tw-cat-body-mover,
    .tw-cat-instance[data-state='instant'] .tw-cat-paws-mover {
      transform: none;
      transition: none;
    }
    .tw-cat-instance[data-state='tapping'] .tw-cat-paw-right {
      animation: tw-paw-tap .16s ease-in-out;
    }
    .tw-cat-instance[data-state='tapping'] .tw-cat-body-mover {
      transform: none;
      transition: none;
      animation: tw-cat-out .11s ease-in .19s forwards;
    }
    .tw-cat-instance[data-state='tapping'] .tw-cat-paws-mover {
      transform: none;
      transition: none;
      animation: tw-cat-out .11s ease-in .16s forwards;
    }
    .tw-cat-instance[data-state='tapping'] .tw-cat-chip {
      opacity: 0;
      pointer-events: none;
      transition: opacity 90ms ease-out;
    }
    .tw-cat-instance[data-state='bye'] .tw-cat-body-mover,
    .tw-cat-instance[data-state='bye'] .tw-cat-paws-mover {
      transform: translateY(34px) !important;
      transition: transform .11s ease-in !important;
    }
    @keyframes tw-paw-tap {
      40% { transform: translateY(-95px); }
      78% { transform: translateY(48px); }
    }
    @keyframes tw-cat-out {
      to { transform: translateY(34px); }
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

    /* the grey text: same font, size and place as the text of the field */
    .tw-ghost {
      position: fixed;
      box-sizing: border-box;
      pointer-events: none;
      user-select: none;
      color: #8b8f97;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .tw-ghost[data-multiline='true'] {
      white-space: pre-wrap;
    }

    /* a key */
    .tw-key {
      display: inline-block;
      box-sizing: border-box;
      font: 600 12.5px Host, system-ui;
      border: 1px solid #c6ccd1;
      border-bottom-width: 2px;
      border-radius: 6px;
      padding: 3px 8px;
      margin: 0 11px 0 14px;
    }

    /* the line of keys: 9px under the field, right aligned */
    .tw-line {
      position: fixed;
      box-sizing: border-box;
      font: 500 14px Host, system-ui;
      color: #39424a;
      white-space: nowrap;
      opacity: 0;
      transition: opacity .18s;
      z-index: 4;
      pointer-events: none;
    }
    .tw-line[data-on='true'] { opacity: 1; }
    .tw-line .tw-key:first-child { margin-left: 0; }
    .tw-line[data-corner='true'] {
      right: 24px;
      bottom: 20px;
      left: auto;
      top: auto;
      padding: 9px 16px;
      border: 1px solid #c6ccd1;
      border-radius: 10px;
      background: #fff;
    }

    /* the hint in the corner of the window */
    .tw-hint {
      position: fixed;
      box-sizing: border-box;
      right: 24px;
      bottom: 20px;
      z-index: 9;
      margin: 0;
      font: 600 15px Host, system-ui;
      line-height: normal;
      padding: 9px 16px;
      border: 1px solid #c6ccd1;
      border-bottom-width: 4px;
      border-radius: 10px;
      background: #fff;
      color: #39424a;
      opacity: 0;
      transition: opacity .2s;
      pointer-events: none;
      cursor: pointer;
    }
    .tw-hint[data-on='true'] { opacity: 1; pointer-events: auto; }
    .tw-hint[data-down='true'] { border-bottom-width: 1px; transform: translateY(3px); background: #eef1f3; }
    .tw-hint[data-corner='left'] { right: auto; left: 24px; }
    .tw-hint .tw-hint-label { color: #8b8f97; font-weight: 500; margin-right: 9px; }

    /* the big cat on the cookie banner: 172 x 70.6 */
    .tw-big {
      position: fixed;
      left: 380px;
      bottom: 132px;
      width: 172px;
      height: 78px;
      z-index: 6;
      line-height: 0;
      pointer-events: none;
      transition: bottom .42s cubic-bezier(.45,0,.55,1.25) .42s;
    }
    .tw-big[data-flipped='true'] {
      bottom: auto;
      transform: scaleY(-1);
      transition: none;
    }
    .tw-big .tw-big-body {
      position: absolute;
      inset: 0 0 7px;
      overflow: hidden;
    }
    .tw-big .tw-big-paws {
      position: absolute;
      inset: 0;
      opacity: 0;
    }
    .tw-big .tw-big-mover {
      padding-top: 7px;
      transform: translateY(80px);
    }
    .tw-big .tw-big-paws .tw-big-mover {
      clip-path: inset(-60px -40px 0 -40px);
    }
    .tw-big svg {
      width: 172px !important;
      height: 70.6px !important;
      overflow: visible;
      display: block;
    }
    .tw-big[data-state='open'] .tw-big-mover {
      transform: none;
      transition: transform .24s cubic-bezier(.22,1,.36,1);
    }
    .tw-big[data-state='open'] .tw-big-paws {
      opacity: 1;
      transition: opacity 0s .09s;
    }
    .tw-big[data-state='open'] .tw-big-paws .tw-big-mover {
      transition-delay: .07s;
    }
    .tw-big[data-hit='true'] .tw-cat-paw-right {
      animation: tw-big-hit .34s ease-in-out;
    }
    .tw-big[data-low='true'] { bottom: 0 !important; }
    .tw-big[data-gone='true'] .tw-big-paws {
      opacity: 0;
      transition: opacity 0s .08s;
    }
    .tw-big[data-gone='true'] .tw-big-mover {
      transform: translateY(80px) !important;
      transition: transform .2s ease-in !important;
    }
    @keyframes tw-big-hit {
      45% { transform: translateY(-190px); }
      80% { transform: translateY(70px); }
    }

    /* on a dark page: only these colors change */
    .tw-line[data-dark='true'] { color: #c3c9cf; }
    .tw-line[data-dark='true'] .tw-key,
    .tw-hint[data-dark='true'] .tw-key { border-color: #555b63; }
    .tw-hint[data-dark='true'],
    .tw-line[data-corner='true'][data-dark='true'] {
      background: #1f2226;
      border-color: #43494f;
      color: #e4e7ea;
    }
    .tw-hint[data-dark='true'][data-down='true'] { background: #2a2e33; }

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
      .tw-cat-instance[data-state='bye'] .tw-cat-body-mover,
      .tw-cat-instance[data-state='bye'] .tw-cat-paws-mover,
      .tw-cat-chip,
      .tw-line,
      .tw-hint,
      .tw-big,
      .tw-big .tw-big-mover,
      .tw-big .tw-big-paws,
      .tw-big[data-hit='true'] .tw-cat-paw-right {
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

  // Army state
  interface ArmyItem {
    action: AutofillAction;
    resolved: ResolvedElement;
    isCat: boolean;
    catInstance: HTMLDivElement | null;
    ghostEl: HTMLDivElement | null;
    boxEl: HTMLDivElement | null;
    pillEl: HTMLDivElement | null;
    risen: boolean;
    live: boolean;
    originalPlaceholder: string;
    placeholderCleared: boolean;
  }

  let activePlan: AutofillPlan | null = null;
  let activeSource: 'memory' | 'ai' | undefined = undefined;
  let armyItems = new Map<number, ArmyItem>();
  let armyOrder: number[] = [];
  let waveTimers: number[] = [];
  let confirmTimers: number[] = [];
  let confirmingWave = false;
  let confirmPending: {
    items: ArmyItem[];
    done: Set<number>;
    undoRecords: UndoRecord[];
    appliedIndices: number[];
    appliedFills: { label: string; value: string }[];
    source?: 'memory' | 'ai';
    snapshotId: string;
    resolve: () => void;
  } | null = null;
  const altCGate = createAltCGate();

  let currentTheme: ThemeMode = 'dark';
  let currentAccent: string = DEFAULT_ACCENT;
  let currentLang: UiLanguage = 'en';
  let style: SuggestionStyle = { ...DEFAULT_STYLE };
  let autoFilledHook: ((el: HTMLElement, value: string) => void) | null = null;
  let observer: ResizeObserver | null = null;
  let rafId: number | null = null;
  let flashTimer: number | null = null;
  let toastTimer: number | null = null;
  let hintDownTimer: number | null = null;
  let busy = false;
  let listenersAttached = false;
  let programmaticWrite = false;
  let concealedState = false;

  // Synchronous per-frame list of memory-filled values (redacted before any AI call).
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

  // Lazy DOM nodes (zero nodes before first cat/hint/line/banner).
  let catLayer: HTMLDivElement | null = null;
  let keyLineEl: HTMLDivElement | null = null;
  let hintEl: HTMLButtonElement | null = null;
  let catGhost: HTMLDivElement | null = null;
  let catWarning: HTMLDivElement | null = null;
  const exitingCats = new Map<HTMLDivElement, number>();
  const escSuppressed = new WeakSet<HTMLElement>();

  // Single-field cat state
  interface ActiveCatState {
    el: HTMLInputElement | HTMLTextAreaElement;
    match: MemoryMatch;
    selectedIndex: number;
    topDomain: string | null;
    hostEl: Element | null;
    onAutoFilled?: (el: HTMLInputElement | HTMLTextAreaElement, value: string) => void;
    originalPlaceholder: string;
    placeholderCleared: boolean;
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
  let activeCat: ActiveCatState | null = null;
  let lastCatUndo: LastCatUndoState | null = null;
  let activeLongNotice: LongNoticeState | null = null;

  // Cookie banner proposal state
  interface ActiveBannerState {
    banner: FoundCookieBanner;
    opts: BannerProposalOptions;
    bigCat: HTMLDivElement;
    busy: boolean;
    flipped: boolean;
  }
  let activeBanner: ActiveBannerState | null = null;

  // Proactive form hint state
  interface ActiveProactiveHintState {
    count: number;
    opts: ProactiveHintOptions;
    corner: 'right' | 'left';
  }
  let activeHint: ActiveProactiveHintState | null = null;

  const ensureCatLayer = (): HTMLDivElement => {
    if (catLayer) return catLayer;
    catLayer = document.createElement('div');
    catLayer.className = 'tw-cat-layer';
    if (concealedState) catLayer.dataset.concealed = 'true';
    shadow.append(catLayer);
    applyThemeVars(catLayer, currentAccent);
    return catLayer;
  };

  const buildCatDom = (extraClass = '', withChip = false): {
    instance: HTMLDivElement;
    chip: HTMLButtonElement | null;
  } => {
    const sparks = catSparksColor(currentAccent);
    const instance = document.createElement('div');
    instance.className = `tw-cat-instance${extraClass ? ` ${extraClass}` : ''}`;
    instance.dataset.catPeek = 'true';
    if (withChip) instance.dataset.hasChip = 'true';

    const stack = document.createElement('div');
    stack.className = 'tw-cat-stack';

    const bodyMask = document.createElement('div');
    bodyMask.className = 'tw-cat-body-mask';
    const bodyMover = document.createElement('div');
    bodyMover.className = 'tw-cat-body-mover';
    bodyMover.append(createCatBodySvg({ accent: sparks }));
    bodyMask.append(bodyMover);

    const pawsMask = document.createElement('div');
    pawsMask.className = 'tw-cat-paws-mask';
    const pawsMover = document.createElement('div');
    pawsMover.className = 'tw-cat-paws-mover';
    pawsMover.append(createCatPawsSvg());
    pawsMask.append(pawsMover);

    stack.append(bodyMask, pawsMask);
    instance.append(stack);

    let chip: HTMLButtonElement | null = null;
    if (withChip) {
      chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'tw-cat-chip';
      chip.dataset.catChip = 'true';
      instance.append(chip);
    }
    return { instance, chip };
  };

  const buildBigCatDom = (): HTMLDivElement => {
    const sparks = catSparksColor(currentAccent);
    const big = document.createElement('div');
    big.className = 'tw-big';
    big.dataset.bigCat = 'true';

    const bodyMask = document.createElement('div');
    bodyMask.className = 'tw-big-body';
    const bodyMover = document.createElement('div');
    bodyMover.className = 'tw-big-mover';
    bodyMover.append(createCatBodySvg({ accent: sparks, width: 172, height: 70.6 }));
    bodyMask.append(bodyMover);

    const pawsMask = document.createElement('div');
    pawsMask.className = 'tw-big-paws';
    const pawsMover = document.createElement('div');
    pawsMover.className = 'tw-big-mover';
    pawsMover.append(createCatPawsSvg({ width: 172, height: 70.6 }));
    pawsMask.append(pawsMover);

    big.append(bodyMask, pawsMask);
    return big;
  };

  const ensureHintEl = (): HTMLButtonElement => {
    if (hintEl) return hintEl;
    ensureHostFontLoaded();
    const el = document.createElement('button');
    el.type = 'button';
    el.className = 'tw-hint';
    el.dataset.catHint = 'true';
    const label = document.createElement('span');
    label.className = 'tw-hint-label';
    const keyText = document.createTextNode('');
    el.append(label, keyText);
    el.addEventListener('mousedown', (event) => {
      event.preventDefault();
    });
    el.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      event.stopPropagation();
      pulseHintDown();
      if (activeBanner && !activeBanner.busy) {
        void knockBanner();
      } else if (activeHint) {
        const cb = activeHint.opts.onAction;
        window.setTimeout(() => cb?.(), 130);
      }
    });
    ensureCatLayer().append(el);
    hintEl = el;
    return el;
  };

  const renderHintContent = (label: string, keyBinding: string): void => {
    const el = ensureHintEl();
    const span = el.querySelector('.tw-hint-label');
    if (span) span.textContent = label;
    const keyNode = el.lastChild;
    if (keyNode && keyNode.nodeType === Node.TEXT_NODE) {
      keyNode.nodeValue = formatKeyLabel(keyBinding);
    }
    el.dataset.dark = String(isPageBackgroundDark());
  };

  const pulseHintDown = (): void => {
    if (!hintEl || hintEl.dataset.on !== 'true') return;
    if (hintDownTimer !== null) clearTimeout(hintDownTimer);
    hintEl.dataset.down = 'true';
    hintDownTimer = window.setTimeout(() => {
      hintDownTimer = null;
      if (hintEl) delete hintEl.dataset.down;
    }, 130);
  };

  const ensureKeyLineEl = (): HTMLDivElement => {
    if (keyLineEl) return keyLineEl;
    ensureHostFontLoaded();
    const el = document.createElement('div');
    el.className = 'tw-line';
    el.dataset.keyLine = 'true';
    ensureCatLayer().append(el);
    keyLineEl = el;
    return el;
  };

  const updateKeyLineContent = (): void => {
    const el = ensureKeyLineEl();
    el.replaceChildren();
    const pairs: [string, string][] = [
      [formatKeyLabel(style.acceptShortcut ?? DEFAULT_SHORTCUTS.acceptSuggestion), t(currentLang, 'cat.keyConfirm')],
      [formatKeyLabel(style.catActionShortcut ?? DEFAULT_SHORTCUTS.catAction), t(currentLang, 'cat.keyConfirmAll')],
      [formatKeyLabel(style.editSuggestionShortcut ?? DEFAULT_SHORTCUTS.editSuggestion), t(currentLang, 'cat.keyEdit')],
    ];
    for (const [keyText, labelText] of pairs) {
      const k = document.createElement('span');
      k.className = 'tw-key';
      k.textContent = keyText;
      el.append(k, document.createTextNode(labelText));
    }
  };

  const hideKeyLine = (): void => {
    if (keyLineEl) delete keyLineEl.dataset.on;
  };

  const positionKeyLine = (): void => {
    if (!activePlan || confirmingWave) {
      hideKeyLine();
      return;
    }
    const focused = deepActiveElement();
    let focusedItem: ArmyItem | null = null;
    for (const item of armyItems.values()) {
      if (!item.live) continue;
      const liveResolved = resolveActionElement(activePlan.snapshotId, item.action);
      if (liveResolved && matchesActiveElement(focused, liveResolved)) {
        item.resolved = liveResolved;
        focusedItem = item;
        break;
      }
    }
    if (!focusedItem) {
      hideKeyLine();
      return;
    }

    const rect = getVisualRect(focusedItem.resolved);
    if (rect.width < 2 || rect.height < 2 || rect.bottom < 0 || rect.top > window.innerHeight) {
      hideKeyLine();
      return;
    }

    updateKeyLineContent();
    const line = ensureKeyLineEl();
    const free = isSpaceBelowFieldFree(focusedItem.resolved.element, shadow.host);
    line.dataset.dark = String(isPageBackgroundDark(free ? focusedItem.resolved.element : null));
    line.dataset.corner = String(!free);
    if (free) {
      line.style.left = '';
      line.style.bottom = '';
      line.style.right = `${Math.max(8, Math.round(window.innerWidth - rect.right))}px`;
      line.style.top = `${Math.round(rect.bottom + 9)}px`;
    } else {
      line.style.left = '';
      line.style.top = '';
      line.style.right = '';
      line.style.bottom = '';
    }
    void line.offsetWidth;
    line.dataset.on = 'true';
  };

  const clearTimerList = (list: number[]): void => {
    for (const id of list) clearTimeout(id);
    list.length = 0;
  };

  const scheduleExitingRemoval = (node: HTMLDivElement | null, state: 'tapping' | 'bye', ms: number): void => {
    if (!node) return;
    if (prefersReducedMotion()) {
      node.remove();
      return;
    }
    node.dataset.state = state;
    const timer = window.setTimeout(() => {
      exitingCats.delete(node);
      node.remove();
    }, ms);
    exitingCats.set(node, timer);
  };

  const clearAllExitingCats = (): void => {
    for (const [node, timer] of exitingCats) {
      clearTimeout(timer);
      node.remove();
    }
    exitingCats.clear();
  };

  const restorePlaceholder = (el: HTMLElement, original: string, cleared: boolean): void => {
    if (!cleared) return;
    if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.isConnected && el.placeholder === '') {
      el.placeholder = original;
    }
  };

  const restoreCatPlaceholder = (state: ActiveCatState | null): void => {
    if (!state || !state.placeholderCleared) return;
    state.placeholderCleared = false;
    restorePlaceholder(state.el, state.originalPlaceholder, true);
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

  const hideCat = (restore = true): void => {
    const prev = activeCat;
    activeCat = null;
    if (restore) restoreCatPlaceholder(prev);
    removeActiveCatDom(prev);
    syncListenerState();
  };

  const hideProactiveHint = (): void => {
    activeHint = null;
    if (!activeBanner && hintEl) {
      delete hintEl.dataset.on;
      delete hintEl.dataset.down;
      delete hintEl.dataset.corner;
      hintEl.style.bottom = '';
      hintEl.style.top = '';
    }
    syncListenerState();
  };

  const positionProactiveHint = (): void => {
    if (!activeHint || activePlan || activeBanner || !hintEl) return;
    const el = hintEl;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const hintW = Math.max(150, el.offsetWidth || 160);
    const hintH = Math.max(40, el.offsetHeight || 43);
    const rightRect = { left: vw - 24 - hintW, right: vw - 24, top: vh - 20 - hintH, bottom: vh - 20 };
    const leftRect = { left: 24, right: 24 + hintW, top: vh - 20 - hintH, bottom: vh - 20 };

    const winRect = activeHint.opts.getWindowRect
      ? activeHint.opts.getWindowRect()
      : activeHint.opts.windowRect;
    const winHitsRight = Boolean(winRect && winRect.width > 0 && rectsOverlap(rightRect, winRect, 8));
    const winHitsLeft = Boolean(winRect && winRect.width > 0 && rectsOverlap(leftRect, winRect, 8));
    const ctrlHitsRight = doesRectCoverPageControl(rightRect, shadow.host);
    const ctrlHitsLeft = doesRectCoverPageControl(leftRect, shadow.host);

    if (!winHitsRight && !ctrlHitsRight) {
      activeHint.corner = 'right';
      delete el.dataset.corner;
      el.dataset.on = 'true';
    } else if (!winHitsLeft && !ctrlHitsLeft) {
      activeHint.corner = 'left';
      el.dataset.corner = 'left';
      el.dataset.on = 'true';
    } else {
      // Neither corner is safe without covering a field/button/window -> keep hidden until scroll/resize frees one.
      delete el.dataset.on;
    }
  };

  const showProactiveHint = (count: number, opts: ProactiveHintOptions): void => {
    if (activePlan || activeBanner || count < 1) return;
    hideStatus();
    currentLang = opts.lang;
    activeHint = { count, opts, corner: activeHint?.corner ?? 'right' };
    const el = ensureHintEl();
    const label =
      count === 1 ? t(currentLang, 'cat.fillFieldsOne') : t(currentLang, 'cat.fillFields', { count });
    renderHintContent(label, opts.catActionShortcut);
    el.style.top = '';
    el.style.bottom = '';
    el.style.left = '';
    el.style.right = '';
    positionProactiveHint();
    attachListeners();
  };

  const positionBannerProposal = (): void => {
    if (!activeBanner) return;
    const { banner, bigCat, opts } = activeBanner;
    if (!isBannerStillPresent(banner.container) && !activeBanner.busy) {
      hideBannerProposal();
      opts.onGone?.();
      return;
    }
    if (activeBanner.busy) return;
    const rect = banner.container.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const flipped = rect.top < 78;
    activeBanner.flipped = flipped;
    const left = Math.round(Math.max(8, Math.min(vw - 180, rect.left + (rect.width - 172) / 2)));
    bigCat.style.left = `${left}px`;
    if (flipped) {
      bigCat.dataset.flipped = 'true';
      bigCat.style.bottom = 'auto';
      bigCat.style.top = `${Math.round(rect.bottom)}px`;
    } else {
      delete bigCat.dataset.flipped;
      bigCat.style.top = '';
      bigCat.style.bottom = `${Math.round(vh - rect.top)}px`;
    }
    if (hintEl && hintEl.dataset.on === 'true') {
      delete hintEl.dataset.corner;
      const catRect: HintRect = flipped
        ? { left, top: Math.round(rect.bottom), right: left + 172, bottom: Math.round(rect.bottom + 78) }
        : { left, top: Math.round(rect.top - 78), right: left + 172, bottom: Math.round(rect.top) };
      const hintW = Math.max(150, hintEl.offsetWidth || 181);
      const hintH = Math.max(38, hintEl.offsetHeight || 43);
      const btnRects: HintRect[] = [];
      const searchRoot: ParentNode = banner.container.shadowRoot ?? banner.container;
      for (const btn of searchRoot.querySelectorAll('button, [role="button"], input[type="button"], input[type="submit"], a')) {
        if (!(btn instanceof HTMLElement)) continue;
        const br = btn.getBoundingClientRect();
        if (br.width >= 16 && br.height >= 16) {
          btnRects.push({ left: br.left, top: br.top, right: br.right, bottom: br.bottom });
        }
      }
      const pos = computeBannerHintPosition({
        bannerRect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
        catRect,
        hintSize: { width: hintW, height: hintH },
        viewport: { width: vw, height: vh },
        flipped,
        buttonRects: btnRects,
      });
      if (pos.placement === 'default') {
        hintEl.style.left = '';
        hintEl.style.right = '24px';
        if (flipped) {
          hintEl.style.bottom = 'auto';
          hintEl.style.top = `${Math.round(rect.bottom + 20)}px`;
        } else {
          hintEl.style.top = '';
          hintEl.style.bottom = `${Math.round(vh - rect.top + 20)}px`;
        }
      } else {
        hintEl.style.right = 'auto';
        hintEl.style.bottom = 'auto';
        hintEl.style.left = `${pos.left}px`;
        hintEl.style.top = `${pos.top}px`;
      }
    }
  };

  const hideBannerProposal = (): void => {
    if (!activeBanner) return;
    const prev = activeBanner;
    activeBanner = null;
    prev.bigCat.remove();
    if (hintEl) {
      delete hintEl.dataset.on;
      delete hintEl.dataset.down;
      hintEl.style.bottom = '';
      hintEl.style.top = '';
      hintEl.style.left = '';
      hintEl.style.right = '';
    }
    syncListenerState();
  };

  const showBannerProposal = (banner: FoundCookieBanner, opts: BannerProposalOptions): void => {
    if (activePlan) return;
    hideStatus();
    hideProactiveHint();
    hideBannerProposal();
    currentLang = opts.lang;

    const bigCat = buildBigCatDom();
    ensureCatLayer().append(bigCat);

    const state: ActiveBannerState = {
      banner,
      opts,
      bigCat,
      busy: false,
      flipped: false,
    };
    activeBanner = state;

    renderHintContent(t(currentLang, 'cat.rejectCookies'), opts.catActionShortcut);
    positionBannerProposal();
    attachListeners();

    if (prefersReducedMotion()) {
      bigCat.dataset.state = 'open';
      if (hintEl) {
        hintEl.dataset.on = 'true';
        positionBannerProposal();
      }
    } else {
      void bigCat.offsetWidth;
      bigCat.dataset.state = 'open';
      window.setTimeout(() => {
        if (activeBanner !== state || state.busy) return;
        if (hintEl) {
          hintEl.dataset.on = 'true';
          positionBannerProposal();
        }
      }, 300);
    }
  };

  const knockBanner = async (): Promise<boolean> => {
    if (!activeBanner || activeBanner.busy) return false;
    const state = activeBanner;
    state.busy = true;
    pulseHintDown();
    if (hintEl) {
      delete hintEl.dataset.on;
    }

    const { container, refuseButton } = state.banner;
    const reduce = prefersReducedMotion();
    let fallAnim: Animation | null = null;

    if (!reduce) {
      state.bigCat.dataset.state = 'open';
      state.bigCat.dataset.hit = 'true';
      await delay(150);

      const rect = container.getBoundingClientRect();
      const fallDistance = Math.max(420, window.innerHeight - rect.top + 80);
      try {
        fallAnim = container.animate(
          [
            { transformOrigin: '4% 0', transform: 'rotate(0deg)' },
            { offset: 0.28, transformOrigin: '4% 0', transform: 'rotate(9deg)' },
            { offset: 0.42, transformOrigin: '4% 0', transform: 'rotate(6.5deg)' },
            { offset: 0.56, transformOrigin: '4% 0', transform: 'rotate(8.5deg)' },
            { transformOrigin: '4% 0', transform: `translateY(${Math.round(fallDistance)}px) rotate(19deg)` },
          ],
          { duration: 950, easing: 'cubic-bezier(.5,0,.9,.6)', fill: 'forwards' },
        );
      } catch {
        fallAnim = null;
      }
      state.bigCat.dataset.low = 'true';
      await delay(950);
    }

    // Click the real refuse button once.
    try {
      refuseButton.click();
    } catch {
      // ignore site click error and let the 1.5s check decide honestly
    }

    // Verify for up to 1.5s that the banner is actually gone.
    const deadline = Date.now() + 1500;
    let gone = !isBannerStillPresent(container);
    while (!gone && Date.now() < deadline) {
      await delay(100);
      gone = !isBannerStillPresent(container);
    }

    if (!gone) {
      try {
        fallAnim?.cancel();
      } catch {
        // ignore
      }
      hideBannerProposal();
      showStatus(t(currentLang, 'cat.bannerStuck'), 'info', 0.92, currentAccent, true);
      state.opts.onDismiss?.();
      return false;
    }

    if (!reduce) {
      await delay(600);
      state.bigCat.dataset.gone = 'true';
      await delay(350);
    }

    if (activeBanner === state) {
      hideBannerProposal();
    } else {
      state.bigCat.remove();
    }
    state.opts.onGone?.();
    return true;
  };

  const positionSingleCat = (): void => {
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

    if (canShowGhost) {
      if (!catGhost) {
        catGhost = document.createElement('div');
        catGhost.className = 'tw-ghost';
        catGhost.dataset.catGhost = 'true';
        layerNode.append(catGhost);
      }
      const layout = computeGhostLayout(el, rect);
      const raw = answer.value;
      const preview = isLongAnswer(raw) ? raw.slice(0, 120).replace(/\s+/g, ' ') + '…' : raw;
      applyGhostLayout(catGhost, layout, preview);
    } else if (catGhost) {
      catGhost.remove();
      catGhost = null;
    }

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
      const built = buildCatDom('', hasChip);
      if (built.chip) {
        built.chip.addEventListener('mousedown', (event) => event.preventDefault());
        built.chip.addEventListener('click', (event) => {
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
          positionSingleCat();
        });
      }
      cat.instance = built.instance;
      cat.chip = built.chip;
      layerNode.append(built.instance);
      if (prefersReducedMotion()) {
        built.instance.dataset.state = 'instant';
      } else {
        void built.instance.offsetWidth;
        built.instance.dataset.state = 'open';
      }
    }

    if (cat.chip) {
      const total = cat.match.answers.length;
      const cur = cat.selectedIndex + 1;
      cat.chip.textContent = `${cur}/${total}`;
      cat.chip.setAttribute('aria-label', t(currentLang, 'cat.chipAria', { current: cur, total }));
    }

    // Exact maquette alignment: right edge 9px from field's right edge, top at rect.top - 32px.
    const wrapW = hasChip ? 116 : 78;
    if (roomAbove) {
      const rightOffset = hasChip ? 4 : 9;
      const left = Math.max(6, Math.min(vw - wrapW - 6, Math.round(rect.right - wrapW - rightOffset)));
      cat.instance.style.left = `${left}px`;
      cat.instance.style.top = `${Math.round(rect.top - 32)}px`;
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
    if (catLayer) {
      applyThemeVars(catLayer, accentHex);
      if (activePlan && clamped <= 0) {
        catLayer.style.opacity = '0';
        catLayer.style.visibility = 'hidden';
      } else {
        catLayer.style.opacity = '';
        catLayer.style.visibility = '';
      }
    }
  };

  const setTheme = (theme: ThemeMode, accent: string): void => {
    currentTheme = theme;
    currentAccent = normalizeHex(accent) ?? DEFAULT_ACCENT;
    applyLayerStyle();
    applyThemeVars(toast, currentAccent);
  };

  const setLanguage = (lang: UiLanguage): void => {
    currentLang = lang;
    if (activeCat) positionSingleCat();
    if (activeLongNotice) positionLongNotice();
    if (activePlan && keyLineEl?.dataset.on === 'true') positionKeyLine();
  };

  const isFieldEmptyForGhost = (el: HTMLElement): boolean => {
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      return el.value.trim().length === 0;
    }
    if (el.isContentEditable || el.getAttribute('role') === 'textbox') {
      return (el.innerText || el.textContent || '').trim().length === 0;
    }
    return false;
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

  const ensureArmyItemDom = (item: ArmyItem, showImmediately: boolean): void => {
    const rect = getVisualRect(item.resolved);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const inViewport =
      rect.width >= 2 && rect.height >= 2 && rect.bottom >= 0 && rect.top <= vh && rect.right >= 0 && rect.left <= vw;

    if (!inViewport) {
      if (item.catInstance) {
        item.catInstance.remove();
        item.catInstance = null;
      }
      if (item.ghostEl) {
        item.ghostEl.remove();
        item.ghostEl = null;
      }
      if (item.boxEl) {
        item.boxEl.remove();
        item.boxEl = null;
        item.pillEl = null;
      }
      return;
    }

    if (item.isCat) {
      const layerNode = ensureCatLayer();
      if (!item.catInstance) {
        const built = buildCatDom('', false);
        item.catInstance = built.instance;
        layerNode.append(built.instance);
        if (item.risen || showImmediately) {
          if (showImmediately && prefersReducedMotion()) built.instance.dataset.state = 'instant';
          else {
            void built.instance.offsetWidth;
            built.instance.dataset.state = item.risen ? 'instant' : 'open';
          }
          item.risen = true;
        }
      }
      if (!item.ghostEl) {
        const g = document.createElement('div');
        g.className = 'tw-ghost';
        g.dataset.index = String(item.action.index);
        layerNode.append(g);
        item.ghostEl = g;
      }

      const roomAbove = rect.top >= 32;
      if (roomAbove) {
        item.catInstance.style.left = `${Math.max(4, Math.min(vw - 82, Math.round(rect.right - 87)))}px`;
        item.catInstance.style.top = `${Math.round(rect.top - 32)}px`;
      } else {
        item.catInstance.style.left = `${Math.max(4, Math.min(vw - 82, Math.round(rect.right + 6)))}px`;
        item.catInstance.style.top = `${Math.max(-4, Math.round(rect.top - 6))}px`;
      }

      const val = item.action.value ?? '';
      if (item.risen && val.length > 0 && isFieldEmptyForGhost(item.resolved.element)) {
        item.ghostEl.style.display = 'block';
        const layout = computeGhostLayout(item.resolved.element, rect);
        applyGhostLayout(item.ghostEl, layout, val);
      } else {
        item.ghostEl.style.display = 'none';
      }
      return;
    }

    // Non-text controls (select / radio / checkbox / etc.): clear border + text chip, NO number.
    if (!item.boxEl) {
      const box = document.createElement('div');
      box.className = 'af-box';
      box.dataset.index = String(item.action.index);
      const pill = document.createElement('div');
      pill.className = 'af-pill';
      const label = document.createElement('span');
      label.textContent = describeAction(item.action);
      pill.append(label);
      box.append(pill);
      layer.append(box);
      item.boxEl = box;
      item.pillEl = pill;
    }
    const pad = 3;
    item.boxEl.style.display = 'block';
    item.boxEl.style.left = `${Math.round(rect.left - pad)}px`;
    item.boxEl.style.top = `${Math.round(rect.top - pad)}px`;
    item.boxEl.style.width = `${Math.round(rect.width + pad * 2)}px`;
    item.boxEl.style.height = `${Math.round(rect.height + pad * 2)}px`;
    item.boxEl.style.borderRadius = readTargetRadius(item.resolved.visualTarget);
    if (item.pillEl) {
      item.pillEl.dataset.pos = rect.width < 44 ? 'inline-right' : rect.top < 26 ? 'below' : 'top-right';
    }
    const focused = deepActiveElement();
    item.boxEl.dataset.focused = String(matchesActiveElement(focused, item.resolved));
  };

  const repositionArmy = (): void => {
    rafId = null;
    if (!activePlan) return;
    for (const idx of armyOrder) {
      const item = armyItems.get(idx);
      if (!item || !item.live) continue;
      const liveResolved = resolveActionElement(activePlan.snapshotId, item.action);
      if (!liveResolved) {
        removeArmyItemDom(item, 'none');
        continue;
      }
      item.resolved = liveResolved;
      ensureArmyItemDom(item, item.risen);
    }
    positionKeyLine();
  };

  const removeArmyItemDom = (item: ArmyItem, animate: 'none' | 'tapping' | 'bye'): void => {
    if (item.placeholderCleared) {
      item.placeholderCleared = false;
      restorePlaceholder(item.resolved.element, item.originalPlaceholder, true);
    }
    if (item.catInstance) {
      if (animate === 'none') item.catInstance.remove();
      else scheduleExitingRemoval(item.catInstance, animate, animate === 'tapping' ? 320 : 140);
      item.catInstance = null;
    }
    if (item.ghostEl) {
      item.ghostEl.remove();
      item.ghostEl = null;
    }
    if (item.boxEl) {
      item.boxEl.remove();
      item.boxEl = null;
      item.pillEl = null;
    }
  };

  const dropArmyItem = (index: number, animate: 'tapping' | 'bye' = 'bye'): void => {
    const item = armyItems.get(index);
    if (!item || !item.live) return;
    item.live = false;
    removeArmyItemDom(item, animate);
    if (activePlan) {
      const remaining = activePlan.actions.filter((a) => a.index !== index);
      activePlan = remaining.length ? { snapshotId: activePlan.snapshotId, actions: remaining } : null;
      if (!activePlan) {
        clearTimerList(waveTimers);
        hideKeyLine();
        layer.dataset.active = 'false';
        altCGate.reset();
      }
    }
    syncListenerState();
  };

  const scheduleReposition = (): void => {
    if (rafId !== null) return;
    rafId = requestAnimationFrame(() => {
      repositionArmy();
      if (activeCat) positionSingleCat();
      if (activeLongNotice) positionLongNotice();
      if (activeBanner) positionBannerProposal();
      if (activeHint) positionProactiveHint();
    });
  };

  const findFocusedArmyItem = (): ArmyItem | null => {
    if (!activePlan) return null;
    const focused = deepActiveElement();
    for (const idx of armyOrder) {
      const item = armyItems.get(idx);
      if (!item || !item.live) continue;
      const liveResolved = resolveActionElement(activePlan.snapshotId, item.action);
      if (liveResolved && matchesActiveElement(focused, liveResolved)) {
        item.resolved = liveResolved;
        return item;
      }
    }
    return null;
  };

  const recordFilledMeta = (action: AutofillAction, el: HTMLElement, source?: 'memory' | 'ai'): void => {
    if (action.op !== 'fill') return;
    const val = (action.value ?? '').trim();
    if (!val) return;
    autoFilledHook?.(el, val);
    if (source === 'memory') {
      const scope = detectPersonScope(action.label);
      const qKey = questionKeyForLabel(action.label ?? '', scope) ?? `${scope}:other`;
      recordLocalFilledMemoryValues([{ value: val, category: slotCategoryForKey(qKey, val) }]);
    }
  };

  const finishPendingConfirmWaveSync = (): void => {
    if (!confirmPending) return;
    const pending = confirmPending;
    confirmPending = null;
    clearTimerList(confirmTimers);
    confirmingWave = false;

    for (const item of pending.items) {
      if (pending.done.has(item.action.index)) continue;
      pending.done.add(item.action.index);
      const resolved = resolveActionElement(pending.snapshotId, item.action) ?? item.resolved;
      programmaticWrite = true;
      let res: { applied: boolean; undo: UndoRecord | null } = { applied: false, undo: null };
      try {
        res = executeOneUndoableFillSync(resolved, item.action, shadow.host);
      } finally {
        programmaticWrite = false;
      }
      if (res.applied) {
        if (res.undo) pending.undoRecords.push(res.undo);
        pending.appliedIndices.push(item.action.index);
        if (item.action.op === 'fill' && (item.action.value ?? '').trim()) {
          pending.appliedFills.push({
            label: item.action.label ?? '',
            value: (item.action.value ?? '').trim(),
          });
          recordFilledMeta(item.action, resolved.element, pending.source);
        }
      }
      removeArmyItemDom(item, 'none');
    }

    const applyId = commitUndoRecords(pending.undoRecords);
    const result: AutofillResult = {
      ok: pending.appliedIndices.length > 0 || pending.items.length === 0,
      ...(applyId ? { applyId } : {}),
      appliedCount: pending.appliedIndices.length,
      totalCount: pending.items.length,
      remainingCount: 0,
      outcomes: pending.items.map((item) => ({
        index: item.action.index,
        op: item.action.op,
        status: pending.appliedIndices.includes(item.action.index) ? 'applied' : 'stale',
      })),
    };
    chrome.runtime
      .sendMessage({
        type: 'autofill-applied',
        result,
        remainingPlan: null,
        ...(pending.source ? { source: pending.source } : {}),
        ...(pending.appliedFills.length > 0 ? { appliedFills: pending.appliedFills } : {}),
      } satisfies RuntimeMessage)
      .catch(() => {});
    clear();
    pending.resolve();
  };

  const confirmAll = async (fromKey = false): Promise<{ handled: boolean; blockedByCooldown?: boolean }> => {
    if (!activePlan || confirmingWave) return { handled: false };
    if (fromKey && !altCGate.tryConfirm()) {
      return { handled: true, blockedByCooldown: true };
    }
    if (busy) return { handled: true };

    const currentPlan = activePlan;
    const sourceForReport = activeSource;
    const safeItems: ArmyItem[] = [];
    const droppedItems: ArmyItem[] = [];

    for (const idx of armyOrder) {
      const item = armyItems.get(idx);
      if (!item || !item.live) continue;
      const action = item.action;
      if (action.op === 'click') {
        droppedItems.push(item);
        continue;
      }
      const liveResolved = resolveActionElement(currentPlan.snapshotId, action);
      if (!liveResolved) {
        droppedItems.push(item);
        continue;
      }
      item.resolved = liveResolved;
      if (
        action.op === 'check' &&
        isConsentAcceptCheckboxLabel(readActionFullLabel(action, liveResolved.element))
      ) {
        droppedItems.push(item);
        continue;
      }
      // Never overwrite something the user typed.
      if (
        action.op === 'fill' &&
        (liveResolved.element instanceof HTMLInputElement || liveResolved.element instanceof HTMLTextAreaElement) &&
        liveResolved.element.value.trim().length > 0
      ) {
        droppedItems.push(item);
        continue;
      }
      safeItems.push(item);
    }

    for (const d of droppedItems) {
      d.live = false;
      removeArmyItemDom(d, 'bye');
    }

    hideKeyLine();
    clearTimerList(waveTimers);
    altCGate.reset();
    if (!safeItems.length) {
      clear();
      return { handled: true };
    }

    confirmingWave = true;
    const reduce = prefersReducedMotion() || document.hidden;
    const step = reduce ? 0 : computeWaveStep(safeItems.length, 60, 1200);

    await new Promise<void>((resolve) => {
      const pending = {
        items: safeItems,
        done: new Set<number>(),
        undoRecords: [] as UndoRecord[],
        appliedIndices: [] as number[],
        appliedFills: [] as { label: string; value: string }[],
        source: sourceForReport,
        snapshotId: currentPlan.snapshotId,
        resolve,
      };
      confirmPending = pending;

      const finalizeIfComplete = (): void => {
        if (confirmPending !== pending) return;
        if (pending.done.size < pending.items.length) return;
        confirmPending = null;
        clearTimerList(confirmTimers);
        confirmingWave = false;
        const applyId = commitUndoRecords(pending.undoRecords);
        const result: AutofillResult = {
          ok: pending.appliedIndices.length > 0,
          ...(applyId ? { applyId } : {}),
          appliedCount: pending.appliedIndices.length,
          totalCount: pending.items.length,
          remainingCount: 0,
          outcomes: pending.items.map((item) => ({
            index: item.action.index,
            op: item.action.op,
            status: pending.appliedIndices.includes(item.action.index) ? 'applied' : 'stale',
          })),
        };
        activePlan = null;
        activeSource = undefined;
        armyItems.clear();
        armyOrder = [];
        layer.replaceChildren();
        layer.dataset.active = 'false';
        syncListenerState();
        chrome.runtime
          .sendMessage({
            type: 'autofill-applied',
            result,
            remainingPlan: null,
            ...(pending.source ? { source: pending.source } : {}),
            ...(pending.appliedFills.length > 0 ? { appliedFills: pending.appliedFills } : {}),
          } satisfies RuntimeMessage)
          .catch(() => {});
        resolve();
      };

      if (reduce) {
        finishPendingConfirmWaveSync();
        return;
      }

      safeItems.forEach((item, i) => {
        item.live = false;
        const startDelay = Math.round(40 + i * step);
        const startTimer = window.setTimeout(() => {
          if (confirmPending !== pending) return;
          if (item.catInstance) {
            item.catInstance.dataset.state = 'tapping';
          }
          const hitTimer = window.setTimeout(() => {
            if (confirmPending !== pending || pending.done.has(item.action.index)) return;
            pending.done.add(item.action.index);
            if (item.ghostEl) item.ghostEl.textContent = '';
            void (async () => {
              const resolved = resolveActionElement(pending.snapshotId, item.action) ?? item.resolved;
              programmaticWrite = true;
              let res: { applied: boolean; undo: UndoRecord | null } = { applied: false, undo: null };
              try {
                res = await executeOneUndoableAction(resolved, item.action, shadow.host);
              } finally {
                programmaticWrite = false;
              }
              if (res.applied) {
                if (res.undo) pending.undoRecords.push(res.undo);
                pending.appliedIndices.push(item.action.index);
                if (item.action.op === 'fill' && (item.action.value ?? '').trim()) {
                  pending.appliedFills.push({
                    label: item.action.label ?? '',
                    value: (item.action.value ?? '').trim(),
                  });
                  recordFilledMeta(item.action, resolved.element, pending.source);
                }
              }
              const exitTimer = window.setTimeout(() => {
                removeArmyItemDom(item, 'none');
                finalizeIfComplete();
              }, 190);
              confirmTimers.push(exitTimer);
              finalizeIfComplete();
            })();
          }, 110);
          confirmTimers.push(hitTimer);
        }, startDelay);
        confirmTimers.push(startTimer);
      });
    });

    return { handled: true };
  };

  const acceptFromTab = async (): Promise<void> => {
    if (!activePlan || busy || confirmingWave) return;
    const focusedItem = findFocusedArmyItem();
    if (!focusedItem) return;

    busy = true;
    try {
      const currentPlan = activePlan;
      const { batch } = selectNextTabBatch(currentPlan.actions, focusedItem.action.index);
      if (!batch.length) return;
      const sourceForReport = activeSource;

      // Capture the next live field before dropping this one.
      const curPos = armyOrder.indexOf(focusedItem.action.index);
      const nextIdx =
        armyOrder.slice(curPos + 1).find((id) => armyItems.get(id)?.live) ??
        armyOrder.slice(0, Math.max(0, curPos)).find((id) => armyItems.get(id)?.live) ??
        null;

      const result: AutofillResult = await (async () => {
        programmaticWrite = true;
        try {
          return await executeAutofillActions(
            { snapshotId: currentPlan.snapshotId, actions: batch },
            { hostEl: shadow.host },
          );
        } finally {
          programmaticWrite = false;
        }
      })();

      const appliedIndices = result.outcomes
        .filter((o) => o.status === 'applied')
        .map((o) => o.index);
      const appliedSet = new Set(appliedIndices);
      const appliedFills = batch
        .filter((a) => a.op === 'fill' && appliedSet.has(a.index) && (a.value ?? '').trim())
        .map((a) => ({ label: a.label ?? '', value: (a.value ?? '').trim() }));

      if (appliedFills.length > 0) {
        recordFilledMeta(batch[0]!, focusedItem.resolved.element, sourceForReport);
      }

      dropArmyItem(focusedItem.action.index, 'tapping');
      const remainingPlan = activePlan;
      result.remainingCount = remainingPlan?.actions.length ?? 0;

      if (remainingPlan && nextIdx !== null) {
        const nextItem = armyItems.get(nextIdx);
        if (nextItem) {
          const liveNext = resolveActionElement(remainingPlan.snapshotId, nextItem.action);
          liveNext?.element.focus({ preventScroll: true });
          positionKeyLine();
        }
      } else {
        hideKeyLine();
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

  const editFocusedSuggestion = (): boolean => {
    // 1. Army mode
    if (activePlan && !confirmingWave) {
      const focusedItem = findFocusedArmyItem();
      if (!focusedItem || focusedItem.action.op !== 'fill') return false;
      const el = focusedItem.resolved.element;
      if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return false;
      if (isSensitiveField(extractSafetyMeta(el, focusedItem.action.label))) return false;
      if (hasCardFieldInScope(el, shadow.host, shadow.host.id || 'tabwhisker-host')) return false;
      const val = focusedItem.action.value ?? '';
      restorePlaceholder(el, focusedItem.originalPlaceholder, focusedItem.placeholderCleared);
      focusedItem.placeholderCleared = false;
      writeNativeInputValue(el, val);
      el.focus({ preventScroll: true });
      try {
        el.setSelectionRange(val.length, val.length);
      } catch {
        // email/url/number inputs can reject setSelectionRange in some browsers
      }
      dropArmyItem(focusedItem.action.index, 'bye');
      positionKeyLine();
      return true;
    }

    // 2. Single-cat mode
    if (activeCat) {
      const cat = activeCat;
      const el = cat.el;
      if (document.activeElement !== el) return false;
      if (isSensitiveField(extractSafetyMeta(el)) || hasCardFieldInScope(el, cat.hostEl)) return false;
      const picked = cat.match.answers[cat.selectedIndex] ?? cat.match.answers[0]!;
      const val = picked.value;
      restoreCatPlaceholder(cat);
      writeNativeInputValue(el, val);
      try {
        el.setSelectionRange(val.length, val.length);
      } catch {
        // ignore
      }
      hideCat(false);
      return true;
    }

    return false;
  };

  const onInputEvent = (event: Event): void => {
    if (programmaticWrite) return;
    const target = event.target;
    if (activeCat && target === activeCat.el) {
      hideCat(true);
    }
    if (activePlan && target instanceof Element) {
      for (const idx of armyOrder) {
        const item = armyItems.get(idx);
        if (!item || !item.live) continue;
        if (target === item.resolved.element || item.resolved.element.contains(target)) {
          dropArmyItem(idx, 'bye');
          positionKeyLine();
          break;
        }
      }
    }
    if (lastCatUndo) {
      lastCatUndo.typedSinceFill = true;
    }
    if (activeLongNotice && target === activeLongNotice.el) {
      hideLongNotice();
    }
    scheduleReposition();
  };

  const onFocusInEvent = (): void => {
    if (activePlan) positionKeyLine();
    scheduleReposition();
  };

  const onFocusOutEvent = (event: FocusEvent): void => {
    if (activeCat && event.target === activeCat.el) {
      const next = event.relatedTarget;
      if (next && shadow.contains(next as Node)) return;
      hideCat(true);
    }
    if (activeLongNotice && event.target === activeLongNotice.el) {
      hideLongNotice();
    }
  };

  const onVisibilityChange = (): void => {
    if (document.hidden && confirmPending) {
      finishPendingConfirmWaveSync();
    }
  };

  const onPageHide = (): void => {
    if (confirmPending) {
      finishPendingConfirmWaveSync();
    }
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!event.isTrusted) return;
    if (!chrome?.runtime?.id) {
      clear();
      hideCat(true);
      hideLongNotice();
      hideBannerProposal();
      hideProactiveHint();
      return;
    }

    // Smart Ctrl+Z / Cmd+Z for single-cat Tab fill
    const isUndo =
      (event.ctrlKey || event.metaKey) &&
      !event.altKey &&
      !event.shiftKey &&
      event.key.toLowerCase() === 'z';
    if (isUndo && lastCatUndo && !lastCatUndo.typedSinceFill && !activePlan) {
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

    // Edit suggestion shortcut (`Alt+K` default) on army or single cat
    const editBinding = style.editSuggestionShortcut ?? DEFAULT_SHORTCUTS.editSuggestion;
    if (editBinding && !event.repeat && matchesShortcut(event, editBinding)) {
      if (editFocusedSuggestion()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
    }

    // Army controls
    if (activePlan && style.tabToAccept) {
      const dismissBinding = style.dismissShortcut ?? DEFAULT_SHORTCUTS.dismissSuggestion;
      if (dismissBinding && matchesShortcut(event, dismissBinding)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        for (const idx of armyOrder) {
          const item = armyItems.get(idx);
          if (item?.live) removeArmyItemDom(item, 'bye');
        }
        clear(true);
        chrome.runtime.sendMessage({ type: 'suggestions-dismissed' } satisfies RuntimeMessage).catch(() => {});
        return;
      }

      const acceptBinding = style.acceptShortcut ?? DEFAULT_SHORTCUTS.acceptSuggestion;
      if (acceptBinding && matchesShortcut(event, acceptBinding)) {
        if (document.activeElement === shadow.host) return;
        // Strict: if focus is NOT on a proposed field, let Tab remain the normal browser Tab!
        if (!findFocusedArmyItem()) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        void acceptFromTab();
        return;
      }
      return;
    }

    // Dismiss cookie banner proposal or proactive form hint with Esc when no single cat is active.
    if (event.key === 'Escape' && !activeCat) {
      if (activeBanner && !activeBanner.busy) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const onDismiss = activeBanner.opts.onDismiss;
        hideBannerProposal();
        onDismiss?.();
        return;
      }
      if (activeHint) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const onDismiss = activeHint.opts.onDismiss;
        hideProactiveHint();
        onDismiss?.();
        return;
      }
    }

    // Single cat controls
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

      if (isLong) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }

      restoreCatPlaceholder(cat);
      writeNativeInputValue(el, value);
      cat.onAutoFilled?.(el, value);
      autoFilledHook?.(el, value);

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

      const exitingInstance = cat.instance;
      cat.instance = null;
      cat.chip = null;
      activeCat = null;
      if (catGhost) {
        catGhost.remove();
        catGhost = null;
      }
      scheduleExitingRemoval(exitingInstance, 'tapping', 340);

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
    confirmingWave ||
    activeCat !== null ||
    lastCatUndo !== null ||
    activeLongNotice !== null ||
    activeBanner !== null ||
    activeHint !== null;

  const attachListeners = (): void => {
    if (listenersAttached) return;
    listenersAttached = true;
    window.addEventListener('scroll', scheduleReposition, { capture: true, passive: true });
    window.addEventListener('resize', scheduleReposition, { passive: true });
    document.addEventListener('focusin', onFocusInEvent, { capture: true, passive: true });
    document.addEventListener('focusout', onFocusOutEvent, { capture: true, passive: true });
    document.addEventListener('input', onInputEvent, { capture: true, passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('keydown', onKeyDown, true);
  };

  const detachListeners = (): void => {
    if (!listenersAttached) return;
    listenersAttached = false;
    window.removeEventListener('scroll', scheduleReposition, { capture: true });
    window.removeEventListener('resize', scheduleReposition);
    document.removeEventListener('focusin', onFocusInEvent, { capture: true });
    document.removeEventListener('focusout', onFocusOutEvent, { capture: true });
    document.removeEventListener('input', onInputEvent, { capture: true });
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pagehide', onPageHide);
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
    if (activePlan !== null || confirmingWave) return;
    if (escSuppressed.has(el)) return;
    if (!el.isConnected || el.value.trim().length > 0) return;
    hideCat(true);
    currentLang = options.lang;

    const originalPlaceholder = el.placeholder;
    const placeholderCleared = originalPlaceholder.length > 0;
    if (placeholderCleared) el.placeholder = '';

    activeCat = {
      el,
      match,
      selectedIndex: match.selectedIndex,
      topDomain: options.topDomain,
      hostEl: options.hostEl,
      onAutoFilled: options.onAutoFilled,
      originalPlaceholder,
      placeholderCleared,
      instance: null,
      chip: null,
    };
    attachListeners();
    positionSingleCat();
  };

  const clear = (keepExiting = false): void => {
    clearTimerList(waveTimers);
    if (!confirmingWave) {
      clearTimerList(confirmTimers);
    }
    altCGate.reset();
    for (const item of armyItems.values()) {
      removeArmyItemDom(item, 'none');
    }
    armyItems.clear();
    armyOrder = [];
    activePlan = null;
    activeSource = undefined;
    lastCatUndo = null;
    hideCat(true);
    hideLongNotice();
    hideKeyLine();
    if (!keepExiting) clearAllExitingCats();
    if (flashTimer !== null) {
      clearTimeout(flashTimer);
      flashTimer = null;
    }
    layer.replaceChildren();
    layer.dataset.active = 'false';
    if (catLayer) {
      catLayer.style.opacity = '';
      catLayer.style.visibility = '';
    }
    observer?.disconnect();
    observer = null;
    syncListenerState();
  };

  const setSuggestions = (
    plan: AutofillPlan,
    nextStyle: SuggestionStyle,
    options?: { focusFirst?: boolean; source?: 'memory' | 'ai' },
  ): void => {
    hideStatus();
    hideProactiveHint();
    hideBannerProposal();
    clear();
    style = { ...nextStyle };
    applyLayerStyle();

    if (!plan.actions.length) return;

    // Sort in reading order (visual top, then left) for the entrance wave.
    const sortable: { action: AutofillAction; resolved: ResolvedElement; top: number; left: number; order: number }[] = [];
    plan.actions.forEach((action, order) => {
      const resolved = resolveActionElement(plan.snapshotId, action);
      if (!resolved) return;
      const r = getVisualRect(resolved);
      sortable.push({ action, resolved, top: r.top, left: r.left, order });
    });
    if (!sortable.length) return;
    sortable.sort((a, b) => (Math.abs(a.top - b.top) > 10 ? a.top - b.top : a.left - b.left || a.order - b.order));

    activePlan = {
      snapshotId: plan.snapshotId,
      actions: sortable.map((s) => s.action),
    };
    activeSource = options?.source;
    applyLayerStyle();
    layer.dataset.active = 'true';
    observer = new ResizeObserver(() => scheduleReposition());

    const reduce = prefersReducedMotion();
    const step = reduce ? 0 : computeWaveStep(sortable.length, 50, 1200);
    altCGate.markArmyShown();
    ensureHostFontLoaded();

    sortable.forEach((entry, i) => {
      const isCat = isTextCatAction(entry.action, entry.resolved.element);
      const originalPlaceholder =
        entry.resolved.element instanceof HTMLInputElement || entry.resolved.element instanceof HTMLTextAreaElement
          ? entry.resolved.element.placeholder
          : '';
      const item: ArmyItem = {
        action: entry.action,
        resolved: entry.resolved,
        isCat,
        catInstance: null,
        ghostEl: null,
        boxEl: null,
        pillEl: null,
        risen: reduce,
        live: true,
        originalPlaceholder,
        placeholderCleared: false,
      };
      armyItems.set(entry.action.index, item);
      armyOrder.push(entry.action.index);
      observer?.observe(entry.resolved.visualTarget);

      if (
        isCat &&
        originalPlaceholder.length > 0 &&
        (entry.resolved.element instanceof HTMLInputElement ||
          entry.resolved.element instanceof HTMLTextAreaElement)
      ) {
        entry.resolved.element.placeholder = '';
        item.placeholderCleared = true;
      }

      if (reduce) {
        ensureArmyItemDom(item, true);
      } else {
        const riseTimer = window.setTimeout(() => {
          if (!item.live || !activePlan) return;
          const liveResolved = resolveActionElement(activePlan.snapshotId, item.action);
          if (!liveResolved) return;
          item.resolved = liveResolved;
          ensureArmyItemDom(item, false);
          item.risen = true;
          if (item.catInstance) {
            void item.catInstance.offsetWidth;
            item.catInstance.dataset.state = 'open';
          }
          if (item.ghostEl && (item.action.value ?? '').length > 0 && isFieldEmptyForGhost(liveResolved.element)) {
            item.ghostEl.style.display = 'block';
            applyGhostLayout(item.ghostEl, computeGhostLayout(liveResolved.element, getVisualRect(liveResolved)), item.action.value ?? '');
          }
        }, Math.round(60 + i * step));
        waveTimers.push(riseTimer);
      }
    });

    attachListeners();
    if (options?.focusFirst && style.tabToAccept) {
      const firstItem = armyItems.get(armyOrder[0]!);
      if (firstItem?.live) {
        firstItem.resolved.element.focus({ preventScroll: true });
      }
    }

    const finishWave = (): void => {
      if (!activePlan) return;
      altCGate.markArmyReady();
      positionKeyLine();
    };

    if (reduce) {
      finishWave();
    } else {
      const totalMs = Math.round(60 + (sortable.length - 1) * step + 190);
      const readyTimer = window.setTimeout(finishWave, totalMs);
      waveTimers.push(readyTimer);
    }
  };

  const updateStyle = (nextStyle: SuggestionStyle): void => {
    const labelChanged =
      style.tabToAccept !== nextStyle.tabToAccept ||
      style.acceptShortcut !== nextStyle.acceptShortcut ||
      style.catActionShortcut !== nextStyle.catActionShortcut ||
      style.editSuggestionShortcut !== nextStyle.editSuggestionShortcut;
    style = { ...nextStyle };
    applyLayerStyle();
    if (labelChanged && activePlan) {
      setSuggestions(activePlan, style, { source: activeSource });
    }
  };

  const setConcealed = (concealed: boolean): void => {
    concealedState = concealed;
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
    if (
      !enabled ||
      activePlan !== null ||
      confirmingWave ||
      activeBanner !== null ||
      activeHint !== null ||
      keyLineEl?.dataset.on === 'true' ||
      hintEl?.dataset.on === 'true'
    ) {
      delete toast.dataset.visible;
      return;
    }
    const clamped = Math.max(0, Math.min(1, Number.isFinite(overlayOpacity) ? overlayOpacity : 0.85));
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
    setAutoFilledHook: (fn) => {
      autoFilledHook = fn;
    },
    getLocalFilledMemoryValues,
    recordLocalFilledMemoryValues,
    clearLocalFilledMemoryValues,
    updateStyle,
    setTheme,
    clear: () => clear(false),
    setConcealed,
    flashApplied,
    showStatus,
    hideStatus,
    acceptCurrent: acceptFromTab,
    confirmAll,
    editFocusedSuggestion,
    dismissCurrent,
    showBannerProposal,
    hasBannerProposal: () => activeBanner !== null,
    knockBanner,
    hideBannerProposal,
    showProactiveHint,
    repositionProactiveHint: positionProactiveHint,
    hideProactiveHint,
    hasProactiveHint: () => activeHint !== null && hintEl?.dataset.on === 'true',
    pulseHintDown,
    hasActiveSuggestions: () => activePlan !== null || confirmingWave,
    hasActiveCat: () => activeCat !== null,
    isConfirmingWave: () => confirmingWave,
  };
}
