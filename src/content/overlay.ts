// scroll-locked suggestion borders rendered inside tabwhisker's closed shadow
// root + Cursor-Tab keyboard acceptance (Tab to accept field or plan, Esc to
// dismiss). opacity scales all the way down to 0 (fully transparent) while
// keeping Tab acceptance live. zero timers/listeners run when idle.

import { DEFAULT_ACCENT, normalizeHex, STATUS_TOKENS, themePalette, withAlpha } from '~/shared/accent';
import {
  describeAction,
  selectNextTabBatch,
  type AutofillAction,
  type AutofillPlan,
  type AutofillResult,
} from '~/shared/autofill';
import type { RuntimeMessage, SuggestionStyle } from '~/shared/protocol';
import type { ThemeMode } from '~/shared/settings';
import {
  DEFAULT_SHORTCUTS,
  formatShortcutDisplay,
  matchesShortcut,
} from '~/shared/shortcuts';
import { executeAutofillActions } from './autofill-exec';
import {
  findRemountedStepButton,
  getVisualRect,
  resolveSnapshotElement,
  type ResolvedElement,
} from './snapshot';

export interface AutofillOverlayController {
  setSuggestions(
    plan: AutofillPlan,
    style: SuggestionStyle,
    options?: { focusFirst?: boolean; source?: 'memory' | 'ai' },
  ): void;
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
}

const DEFAULT_STYLE: SuggestionStyle = {
  overlayOpacity: 0.85,
  tabToAccept: true,
  accent: DEFAULT_ACCENT,
  useCdpFallback: false,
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
      position: absolute;
      inset: 3px;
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

  interface GhostTypography {
    fontFamily: string;
    fontSize: string;
    lineHeight: string;
    paddingTop: string;
    paddingLeft: string;
    paddingRight: string;
    textAlign: string;
    multiline: boolean;
  }

  let activePlan: AutofillPlan | null = null;
  let activeSource: 'memory' | 'ai' | undefined = undefined;
  let currentTheme: ThemeMode = 'dark';
  let currentAccent: string = DEFAULT_ACCENT;
  let style: SuggestionStyle = { ...DEFAULT_STYLE };
  let boxes = new Map<number, HTMLDivElement>();
  let boxRefs = new Map<number, { box: HTMLDivElement; ghost: HTMLDivElement | null; pill: HTMLElement | null }>();
  let ghostStyleCache = new WeakMap<HTMLElement, GhostTypography>();
  let observer: ResizeObserver | null = null;
  let rafId: number | null = null;
  let flashTimer: number | null = null;
  let toastTimer: number | null = null;
  let busy = false;
  let listenersAttached = false;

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
  };

  const isFieldEmpty = (el: HTMLElement): boolean => {
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      // avoid colliding with a native placeholder text; the badge still shows the suggestion.
      if (el.placeholder.trim().length > 0) return false;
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

  const readGhostTypography = (el: HTMLElement): GhostTypography => {
    const cached = ghostStyleCache.get(el);
    if (cached) return cached;
    const win = el.ownerDocument.defaultView ?? window;
    const cs = win.getComputedStyle(el);
    const typo: GhostTypography = {
      fontFamily: cs.fontFamily,
      fontSize: cs.fontSize,
      lineHeight: cs.lineHeight,
      paddingTop: cs.paddingTop,
      paddingLeft: cs.paddingLeft,
      paddingRight: cs.paddingRight,
      textAlign: cs.textAlign,
      multiline:
        el instanceof HTMLTextAreaElement ||
        el.isContentEditable ||
        el.getAttribute('role') === 'textbox',
    };
    ghostStyleCache.set(el, typo);
    return typo;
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
      ghostTypo: GhostTypography | null;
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
          ghostTypo: null,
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
          ghostTypo: null,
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
      const ghostTypo = showGhost ? readGhostTypography(resolved.element) : null;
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
        ghostTypo,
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
        if (item.ghostText && item.ghostTypo) {
          item.ghost.style.display = 'block';
          item.ghost.style.fontFamily = item.ghostTypo.fontFamily;
          item.ghost.style.fontSize = item.ghostTypo.fontSize;
          item.ghost.style.lineHeight = item.ghostTypo.lineHeight;
          item.ghost.style.paddingTop = item.ghostTypo.paddingTop;
          item.ghost.style.paddingLeft = item.ghostTypo.paddingLeft;
          item.ghost.style.paddingRight = item.ghostTypo.paddingRight;
          item.ghost.style.textAlign = item.ghostTypo.textAlign;
          item.ghost.dataset.multiline = String(item.ghostTypo.multiline);
          item.ghost.textContent = item.ghostTypo.multiline
            ? item.ghostText
            : item.ghostText.replace(/\s+/g, ' ');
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
    rafId = requestAnimationFrame(reposition);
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
        { useCdpFallback: style.useCdpFallback === true, hostEl: shadow.host },
      );

      const remainingPlan: AutofillPlan | null = remainingActions.length
        ? { snapshotId: currentPlan.snapshotId, actions: remainingActions }
        : null;

      result.remainingCount = remainingActions.length;

      const appliedIndices = result.outcomes
        .filter((o) => o.status === 'applied' || o.status === 'applied-cdp')
        .map((o) => o.index);
      const appliedSet = new Set(appliedIndices);
      const appliedFills = batch
        .filter((a) => a.op === 'fill' && appliedSet.has(a.index) && (a.value ?? '').trim())
        .map((a) => ({ label: a.label ?? '', value: (a.value ?? '').trim() }));
      const sourceForReport = activeSource;

      if (remainingPlan) {
        setSuggestions(remainingPlan, style, { source: sourceForReport });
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

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!event.isTrusted) return;
    if (!chrome?.runtime?.id) {
      clear();
      return;
    }
    if (!activePlan || !style.tabToAccept) return;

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
  };

  const attachListeners = (): void => {
    if (listenersAttached) return;
    listenersAttached = true;
    window.addEventListener('scroll', scheduleReposition, { capture: true, passive: true });
    window.addEventListener('resize', scheduleReposition, { passive: true });
    document.addEventListener('focusin', scheduleReposition, { capture: true, passive: true });
    document.addEventListener('input', scheduleReposition, { capture: true, passive: true });
    window.addEventListener('keydown', onKeyDown, true);
  };

  const detachListeners = (): void => {
    if (!listenersAttached) return;
    listenersAttached = false;
    window.removeEventListener('scroll', scheduleReposition, { capture: true });
    window.removeEventListener('resize', scheduleReposition);
    document.removeEventListener('focusin', scheduleReposition, { capture: true });
    document.removeEventListener('input', scheduleReposition, { capture: true });
    window.removeEventListener('keydown', onKeyDown, true);
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    observer?.disconnect();
    observer = null;
  };

  const clear = (): void => {
    activePlan = null;
    activeSource = undefined;
    detachListeners();
    if (flashTimer !== null) {
      clearTimeout(flashTimer);
      flashTimer = null;
    }
    boxes.clear();
    boxRefs.clear();
    ghostStyleCache = new WeakMap();
    layer.replaceChildren();
    layer.dataset.active = 'false';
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
      setSuggestions(activePlan, style);
    }
  };

  const setConcealed = (concealed: boolean): void => {
    if (concealed) {
      layer.dataset.concealed = 'true';
      toast.dataset.concealed = 'true';
    } else {
      delete layer.dataset.concealed;
      delete toast.dataset.concealed;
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
  };
}
