// scroll-locked click-through spatial guidance marks ([POINT] and [RECT])
// rendered inside tabwhisker's closed shadow root. each mark anchors to the
// underlying DOM element via `document.elementsFromPoint` so annotations follow
// scrolling smoothly at 60 FPS with zero CPU cost when idle.

import { DEFAULT_ACCENT, normalizeHex, themePalette } from '~/shared/accent';
import type { GuidanceMark } from '~/shared/guidance';
import type { RuntimeMessage } from '~/shared/protocol';
import type { ThemeMode } from '~/shared/settings';

export interface GuidanceLayerController {
  setMarks(marks: GuidanceMark[], accent: string): void;
  setTheme(theme: ThemeMode, accent: string): void;
  clear(): void;
  setConcealed(concealed: boolean): void;
  count(): number;
}

interface AnchoredMark {
  mark: GuidanceMark;
  node: HTMLDivElement;
  anchorEl: WeakRef<Element> | null;
  /** offset relative to anchorEl's bounding rect at anchor time. */
  dx: number;
  dy: number;
  width: number;
  height: number;
  /** fallback viewport pixel coordinates if no DOM anchor exists. */
  fallbackX: number;
  fallbackY: number;
}

export function createGuidanceLayer(shadow: ShadowRoot, hostId: string): GuidanceLayerController {
  const styleEl = document.createElement('style');
  styleEl.textContent = `
    .guidance-layer {
      position: fixed;
      inset: 0;
      z-index: 2147483644;
      pointer-events: none;
      overflow: hidden;
    }
    .guidance-layer[data-concealed='true'] {
      visibility: hidden !important;
    }
    .tw-point {
      position: fixed;
      width: 20px;
      height: 20px;
      margin-left: -10px;
      margin-top: -10px;
      border-radius: 999px;
      border: 1.5px solid var(--tw-g-accent, #d42675);
      background: color-mix(in srgb, var(--tw-g-accent, #d42675) 14%, transparent);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--tw-g-accent, #d42675) 22%, transparent);
    }
    .tw-point::after {
      content: '';
      position: absolute;
      inset: 5px;
      border-radius: 999px;
      background: var(--tw-g-accent, #d42675);
    }
    .tw-rect {
      position: fixed;
      box-sizing: border-box;
      border: 1.5px solid var(--tw-g-accent, #d42675);
      border-radius: 6px;
      background: color-mix(in srgb, var(--tw-g-accent, #d42675) 8%, transparent);
      box-shadow: 0 0 0 3px color-mix(in srgb, var(--tw-g-accent, #d42675) 22%, transparent);
    }
    .tw-g-label {
      position: absolute;
      left: 50%;
      top: -26px;
      transform: translateX(-50%);
      display: inline-flex;
      align-items: center;
      gap: 4px;
      max-width: 240px;
      padding: 2px 8px;
      border-radius: 6px;
      background: var(--tw-g-surface, #18181b);
      border: 1px solid var(--tw-g-border, #ffffff24);
      color: var(--tw-g-fg, #ededef);
      font: 500 11px/1.35 system-ui, -apple-system, sans-serif;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      box-shadow: var(--tw-g-shadow, 0 8px 24px -6px rgba(0, 0, 0, 0.48));
    }
    .tw-rect > .tw-g-label {
      left: -1px;
      transform: none;
    }
    .tw-g-label[data-pos='below'] {
      top: calc(100% + 6px);
    }
  `;

  const layer = document.createElement('div');
  layer.className = 'guidance-layer';
  shadow.append(styleEl, layer);

  let items: AnchoredMark[] = [];
  let rafId: number | null = null;
  let observer: ResizeObserver | null = null;
  let listenersAttached = false;

  const findAnchorAt = (cx: number, cy: number): Element | null => {
    const stack = document.elementsFromPoint(cx, cy);
    for (const el of stack) {
      if (el.id === hostId || el.closest(`#${hostId}`)) continue;
      if (el === document.documentElement || el === document.body) continue;
      return el;
    }
    return null;
  };

  const positionAll = (): void => {
    rafId = null;
    const vw = window.innerWidth;
    const vh = window.innerHeight;

    for (const entry of items) {
      const anchor = entry.anchorEl?.deref() ?? null;
      let left: number;
      let top: number;

      if (anchor && anchor.isConnected) {
        const rect = anchor.getBoundingClientRect();
        left = rect.left + entry.dx;
        top = rect.top + entry.dy;
      } else {
        left = entry.fallbackX;
        top = entry.fallbackY;
      }

      const outOfView =
        left + entry.width < -24 ||
        left > vw + 24 ||
        top + entry.height < -24 ||
        top > vh + 24;

      if (outOfView) {
        entry.node.style.display = 'none';
        continue;
      }

      entry.node.style.display = 'block';
      entry.node.style.left = `${Math.round(left)}px`;
      entry.node.style.top = `${Math.round(top)}px`;
      if (entry.mark.kind === 'rect') {
        entry.node.style.width = `${Math.round(entry.width)}px`;
        entry.node.style.height = `${Math.round(entry.height)}px`;
      }

      const labelEl = entry.node.querySelector('.tw-g-label') as HTMLElement | null;
      if (labelEl) {
        if (top < 32) labelEl.dataset.pos = 'below';
        else delete labelEl.dataset.pos;
      }
    }
  };

  const schedulePosition = (): void => {
    if (rafId !== null) return;
    rafId = requestAnimationFrame(positionAll);
  };

  const notifyCount = (count: number): void => {
    if (!chrome?.runtime?.id) return;
    chrome.runtime
      .sendMessage({ type: 'guidance-state', count } satisfies RuntimeMessage)
      .catch(() => {});
  };

  const attachListeners = (): void => {
    if (listenersAttached) return;
    listenersAttached = true;
    window.addEventListener('scroll', schedulePosition, { capture: true, passive: true });
    window.addEventListener('resize', schedulePosition, { passive: true });
  };

  const detachListeners = (): void => {
    if (!listenersAttached) return;
    listenersAttached = false;
    window.removeEventListener('scroll', schedulePosition, { capture: true });
    window.removeEventListener('resize', schedulePosition);
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    observer?.disconnect();
    observer = null;
  };

  const clear = (): void => {
    const hadItems = items.length > 0;
    items = [];
    detachListeners();
    layer.replaceChildren();
    if (hadItems) notifyCount(0);
  };

  const setMarks = (marks: GuidanceMark[], accent: string): void => {
    items = [];
    detachListeners();
    layer.replaceChildren();

    if (!marks.length) {
      notifyCount(0);
      return;
    }

    layer.style.setProperty('--tw-g-accent', normalizeHex(accent) ?? DEFAULT_ACCENT);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    observer = new ResizeObserver(() => schedulePosition());

    for (const mark of marks) {
      const node = document.createElement('div');
      let px: number;
      let py: number;
      let w = 22;
      let h = 22;
      let probeX: number;
      let probeY: number;

      if (mark.kind === 'point') {
        node.className = 'tw-point';
        px = (mark.x / 1000) * vw;
        py = (mark.y / 1000) * vh;
        probeX = px;
        probeY = py;
      } else {
        node.className = 'tw-rect';
        px = (mark.x1 / 1000) * vw;
        py = (mark.y1 / 1000) * vh;
        w = Math.max(18, ((mark.x2 - mark.x1) / 1000) * vw);
        h = Math.max(18, ((mark.y2 - mark.y1) / 1000) * vh);
        probeX = px + w / 2;
        probeY = py + h / 2;
      }

      if (mark.label) {
        const label = document.createElement('div');
        label.className = 'tw-g-label';
        label.textContent = mark.label;
        node.append(label);
      }

      const anchor = findAnchorAt(probeX, probeY);
      let dx = 0;
      let dy = 0;
      if (anchor) {
        const r = anchor.getBoundingClientRect();
        dx = px - r.left;
        dy = py - r.top;
        observer.observe(anchor);
      }

      layer.append(node);
      items.push({
        mark,
        node,
        anchorEl: anchor ? new WeakRef(anchor) : null,
        dx,
        dy,
        width: w,
        height: h,
        fallbackX: px,
        fallbackY: py,
      });
    }

    attachListeners();
    positionAll();
    notifyCount(items.length);
  };

  const setConcealed = (concealed: boolean): void => {
    if (concealed) layer.dataset.concealed = 'true';
    else delete layer.dataset.concealed;
  };

  const setTheme = (theme: ThemeMode, accent: string): void => {
    const palette = themePalette(accent, theme);
    layer.style.setProperty('--tw-g-surface', palette.elevated);
    layer.style.setProperty('--tw-g-fg', palette.foreground);
    layer.style.setProperty('--tw-g-border', palette.borderStrong);
    layer.style.setProperty('--tw-g-accent', palette.accent);
    layer.style.setProperty('--tw-g-shadow', palette.popoverShadow);
  };

  return {
    setMarks,
    setTheme,
    clear,
    setConcealed,
    count: () => items.length,
  };
}
