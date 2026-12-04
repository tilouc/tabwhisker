// scroll-locked suggestion borders rendered inside tabwhisker's closed shadow
// root + Cursor-Tab keyboard acceptance (Tab to accept field or plan, Esc to
// dismiss). opacity scales all the way down to 0 (fully transparent) while
// keeping Tab acceptance live. zero timers/listeners run when idle.

import {
  describeAction,
  type AutofillAction,
  type AutofillPlan,
  type AutofillResult,
} from '~/shared/autofill';
import type { RuntimeMessage, SuggestionStyle } from '~/shared/protocol';
import {
  DEFAULT_SHORTCUTS,
  formatShortcutDisplay,
  matchesShortcut,
} from '~/shared/shortcuts';
import { executeAutofillActions } from './autofill-exec';
import { getVisualRect, resolveSnapshotElement, type ResolvedElement } from './snapshot';

export interface AutofillOverlayController {
  setSuggestions(
    plan: AutofillPlan,
    style: SuggestionStyle,
    options?: { focusFirst?: boolean },
  ): void;
  updateStyle(style: SuggestionStyle): void;
  clear(): void;
  setConcealed(concealed: boolean): void;
  flashApplied(snapshotId: string, indices: number[]): void;
  showStatus(
    text: string,
    tone: 'busy' | 'good' | 'bad',
    overlayOpacity: number,
    accent: string,
  ): void;
  hasActiveSuggestions(): boolean;
}

const DEFAULT_STYLE: SuggestionStyle = {
  overlayOpacity: 0.85,
  tabToAccept: true,
  accent: '#dd2f7f',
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
      border: 2px solid var(--af-accent, #dd2f7f);
      border-radius: 7px;
      background: color-mix(in srgb, var(--af-accent, #dd2f7f) 10%, transparent);
      box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.35), 0 4px 16px color-mix(in srgb, var(--af-accent, #dd2f7f) 24%, transparent);
      transition: border-color 140ms ease, background 140ms ease, opacity 180ms ease;
    }
    .af-box[data-focused='true'] {
      border-width: 2.5px;
      background: color-mix(in srgb, var(--af-accent, #dd2f7f) 16%, transparent);
    }
    .af-box[data-flash='true'] {
      border-color: #22c55e;
      background: rgba(34, 197, 94, 0.16);
      box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.25), 0 4px 16px rgba(34, 197, 94, 0.28);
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
      background: #141419;
      border: 1px solid var(--af-accent, #dd2f7f);
      color: #f4f4f6;
      font: 500 11px/1.35 system-ui, -apple-system, sans-serif;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.45);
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
      background: var(--af-accent, #dd2f7f);
      color: #ffffff;
      font: 700 10px/1 ui-monospace, monospace;
    }
    .af-kbd {
      margin-left: 3px;
      padding: 0 4px;
      border-radius: 4px;
      border: 1px solid rgba(255, 255, 255, 0.22);
      background: rgba(255, 255, 255, 0.08);
      color: #d4d4d8;
      font: 600 9.5px/1.4 ui-monospace, monospace;
    }
    .af-ghost {
      position: absolute;
      inset: 3px;
      box-sizing: border-box;
      color: rgba(113, 113, 122, 0.72);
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
      border-radius: 9px;
      background: #141419;
      border: 1px solid var(--af-accent, #dd2f7f);
      color: #f4f4f6;
      font: 500 11.5px/1.35 system-ui, -apple-system, sans-serif;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
      transition: opacity 140ms ease-out;
    }
    .af-toast[data-visible='true'] {
      display: inline-flex;
    }
    .af-toast[data-concealed='true'] {
      visibility: hidden !important;
    }
    .af-toast[data-tone='good'] {
      border-color: #22c55e;
    }
    .af-toast[data-tone='bad'] {
      border-color: #ef4444;
    }
    .af-dot {
      width: 6px;
      height: 6px;
      border-radius: 999px;
      background: var(--af-accent, #dd2f7f);
    }
    .af-toast[data-tone='good'] .af-dot {
      background: #22c55e;
    }
    .af-toast[data-tone='bad'] .af-dot {
      background: #ef4444;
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
  let style: SuggestionStyle = { ...DEFAULT_STYLE };
  let boxes = new Map<number, HTMLDivElement>();
  let observer: ResizeObserver | null = null;
  let rafId: number | null = null;
  let flashTimer: number | null = null;
  let toastTimer: number | null = null;
  let busy = false;
  let listenersAttached = false;

  const applyLayerStyle = (): void => {
    const clamped = Math.max(0, Math.min(1, Number.isFinite(style.overlayOpacity) ? style.overlayOpacity : 0.85));
    layer.style.setProperty('--af-accent', style.accent || '#dd2f7f');
    layer.style.opacity = String(clamped);
    layer.style.visibility = clamped <= 0 ? 'hidden' : 'visible';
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

  const syncGhost = (box: HTMLDivElement, resolved: ResolvedElement, action: AutofillAction): void => {
    const ghost = box.querySelector('.af-ghost') as HTMLDivElement | null;
    if (!ghost) return;
    const text = (action.value ?? '').trim();
    if (action.op !== 'fill' || !text || !canRenderGhost(resolved.element) || !isFieldEmpty(resolved.element)) {
      ghost.style.display = 'none';
      return;
    }
    const win = resolved.element.ownerDocument.defaultView ?? window;
    const cs = win.getComputedStyle(resolved.element);
    ghost.style.display = 'block';
    ghost.style.fontFamily = cs.fontFamily;
    ghost.style.fontSize = cs.fontSize;
    ghost.style.lineHeight = cs.lineHeight;
    ghost.style.paddingTop = cs.paddingTop;
    ghost.style.paddingLeft = cs.paddingLeft;
    ghost.style.paddingRight = cs.paddingRight;
    ghost.style.textAlign = cs.textAlign;
    const multiline =
      resolved.element instanceof HTMLTextAreaElement ||
      resolved.element.isContentEditable ||
      resolved.element.getAttribute('role') === 'textbox';
    ghost.dataset.multiline = String(multiline);
    ghost.textContent = multiline ? text : text.replace(/\s+/g, ' ');
  };

  const reposition = (): void => {
    rafId = null;
    if (!activePlan) return;
    const focused = deepActiveElement();
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    const placedPills: { left: number; top: number; right: number; bottom: number }[] = [];
    const overlapsExisting = (l: number, t: number, r: number, b: number): boolean =>
      placedPills.some((p) => l < p.right + 4 && r > p.left - 4 && t < p.bottom + 2 && b > p.top - 2);

    for (const action of activePlan.actions) {
      const box = boxes.get(action.index);
      if (!box) continue;
      const resolved = resolveSnapshotElement(activePlan.snapshotId, action.index);
      if (!resolved) {
        box.style.display = 'none';
        continue;
      }

      const rect = getVisualRect(resolved);
      if (rect.width < 2 || rect.height < 2 || rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) {
        box.style.display = 'none';
        continue;
      }

      const pad = 3;
      const boxLeft = Math.round(rect.left - pad);
      const boxTop = Math.round(rect.top - pad);
      const boxWidth = Math.round(rect.width + pad * 2);
      const boxHeight = Math.round(rect.height + pad * 2);

      box.style.display = 'block';
      box.style.left = `${boxLeft}px`;
      box.style.top = `${boxTop}px`;
      box.style.width = `${boxWidth}px`;
      box.style.height = `${boxHeight}px`;
      box.dataset.focused = String(matchesActiveElement(focused, resolved));
      syncGhost(box, resolved, action);

      const pill = box.querySelector('.af-pill') as HTMLElement | null;
      if (pill) {
        const pillW = Math.min(260, Math.max(88, pill.offsetWidth || 140));
        const pillH = Math.max(20, pill.offsetHeight || 20);
        const canInlineRight = boxLeft + boxWidth + 6 + pillW <= vw - 6;
        const smallControl = rect.width < 44;

        let pos: 'top-right' | 'top-left' | 'inline-right' | 'below' = 'top-right';
        let pl = boxLeft + boxWidth - pillW;
        let pt = boxTop - 22;

        if (smallControl && canInlineRight) {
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

        pill.dataset.pos = pos;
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
      let focusedAction: AutofillAction | null = null;
      for (const action of currentPlan.actions) {
        const resolved = resolveSnapshotElement(currentPlan.snapshotId, action.index);
        if (resolved && matchesActiveElement(focused, resolved)) {
          focusedAction = action;
          break;
        }
      }

      const batch: AutofillAction[] = focusedAction ? [focusedAction] : currentPlan.actions;
      const result: AutofillResult = await executeAutofillActions(
        { snapshotId: currentPlan.snapshotId, actions: batch },
        { useCdpFallback: style.useCdpFallback === true },
      );

      const remainingActions = focusedAction
        ? currentPlan.actions.filter((item) => item.index !== focusedAction!.index)
        : [];
      const remainingPlan: AutofillPlan | null = remainingActions.length
        ? { snapshotId: currentPlan.snapshotId, actions: remainingActions }
        : null;

      result.remainingCount = remainingActions.length;

      const appliedIndices = result.outcomes
        .filter((o) => o.status === 'applied' || o.status === 'applied-cdp')
        .map((o) => o.index);

      if (remainingPlan) {
        setSuggestions(remainingPlan, style);
        // advance focus to the next suggested element for smooth Cursor-Tab stepping.
        const nextResolved = resolveSnapshotElement(remainingPlan.snapshotId, remainingPlan.actions[0]!.index);
        nextResolved?.element.focus({ preventScroll: false });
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
        } satisfies RuntimeMessage)
        .catch(() => {});
    } finally {
      busy = false;
    }
  };

  const onKeyDown = (event: KeyboardEvent): void => {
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
    detachListeners();
    if (flashTimer !== null) {
      clearTimeout(flashTimer);
      flashTimer = null;
    }
    boxes.clear();
    layer.replaceChildren();
    layer.dataset.active = 'false';
  };

  const setSuggestions = (
    plan: AutofillPlan,
    nextStyle: SuggestionStyle,
    options?: { focusFirst?: boolean },
  ): void => {
    clear();
    style = { ...nextStyle };
    applyLayerStyle();

    if (!plan.actions.length) return;
    activePlan = plan;
    layer.dataset.active = 'true';

    observer = new ResizeObserver(() => scheduleReposition());

    let firstResolved: ResolvedElement | null = null;
    plan.actions.forEach((action, order) => {
      const resolved = resolveSnapshotElement(plan.snapshotId, action.index);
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

  const showStatus = (
    text: string,
    tone: 'busy' | 'good' | 'bad',
    overlayOpacity: number,
    accent: string,
  ): void => {
    if (toastTimer !== null) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    const clamped = Math.max(0, Math.min(1, Number.isFinite(overlayOpacity) ? overlayOpacity : 0.85));
    // keep busy/good toasts invisible at 0% transparent opacity, but always
    // surface errors briefly so failures never look like silent dead clicks.
    const effectiveOpacity = tone === 'bad' ? Math.max(clamped, 0.92) : clamped;
    if (effectiveOpacity <= 0 || !text.trim()) {
      delete toast.dataset.visible;
      return;
    }
    toast.style.setProperty('--af-accent', accent || '#dd2f7f');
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

  return {
    setSuggestions,
    updateStyle,
    clear,
    setConcealed,
    flashApplied,
    showStatus,
    hasActiveSuggestions: () => activePlan !== null,
  };
}
