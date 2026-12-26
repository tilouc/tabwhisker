// Precision rectangular crop & click-element selector inside tabwhisker's
// closed shadow root: dims outside the selection, shows corner handles and live
// pixel dimensions, supports click-to-crop on semantic elements, captures
// immediately on release (esc cancels), and never reads sensitive/password
// controls into snapped context text.

import { DEFAULT_ACCENT, normalizeHex, themePalette } from '~/shared/accent';
import { isSensitiveField } from '~/shared/autofill';
import { scoreCircleSnapCandidate, type SnapRect } from '~/shared/guidance';
import { t, type UiLanguage } from '~/shared/i18n';
import type { CircleRect, RuntimeMessage } from '~/shared/protocol';
import type { ThemeMode } from '~/shared/settings';
import { extractSafetyMeta } from './snapshot';

export interface CircleSelectHooks {
  onStart?: () => void;
  onEnd?: (selected: boolean) => void;
}

export interface CircleSelectController {
  start(accent: string): void;
  setTheme(theme: ThemeMode, accent: string, lang?: UiLanguage): void;
  setLanguage(lang: UiLanguage): void;
  cancel(notify?: boolean, reason?: string): void;
  isActive(): boolean;
}

const SEMANTIC_SELECTOR = [
  'pre',
  'code',
  'table',
  'form',
  'fieldset',
  'article',
  'section',
  'blockquote',
  'p',
  'li',
  'h1',
  'h2',
  'h3',
  'img',
  'canvas',
  'figure',
  '[role="radiogroup"]',
  '[class*="question" i]',
  '[class*="problem" i]',
  '[class*="math" i]',
  '.katex-display',
  '.monaco-editor',
  '.cm-editor',
].join(', ');

const HIGH_BOOST_TAGS = new Set(['PRE', 'TABLE', 'FIELDSET', 'FIGURE', 'IMG', 'CANVAS', 'BLOCKQUOTE']);
const DRAG_THRESHOLD_PX = 6;
const MIN_CROP_PX = 12;

function toSnapRect(r: DOMRect): SnapRect {
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}

function extractCleanNodeText(el: Element, limit: number): string {
  if (el instanceof HTMLElement && isSensitiveField(extractSafetyMeta(el))) return '';
  const sensitiveControls = Array.from(
    el.querySelectorAll('input, textarea, select, [contenteditable]'),
  ).filter((node) => node instanceof HTMLElement && isSensitiveField(extractSafetyMeta(node)));
  if (sensitiveControls.length > 0) {
    const clone = el.cloneNode(true) as Element;
    const origControls = Array.from(el.querySelectorAll('input, textarea, select, [contenteditable]'));
    const cloneControls = Array.from(clone.querySelectorAll('input, textarea, select, [contenteditable]'));
    origControls.forEach((origNode, idx) => {
      if (origNode instanceof HTMLElement && isSensitiveField(extractSafetyMeta(origNode))) {
        cloneControls[idx]?.remove();
      }
    });
    clone.querySelectorAll('input[type="password"], script, style, noscript').forEach((n) => n.remove());
    return (clone.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
  }
  const hasNoise = el.querySelector('script, style, noscript') !== null;
  if (hasNoise) {
    const clone = el.cloneNode(true) as Element;
    clone.querySelectorAll('script, style, noscript').forEach((n) => n.remove());
    return (clone.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, limit);
  }
  const raw = (el instanceof HTMLElement ? el.innerText : el.textContent) ?? '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, limit);
}

function extractCleanElementText(el: Element): string {
  return extractCleanNodeText(el, 800);
}

function scrimPath(vw: number, vh: number, hole?: { x: number; y: number; width: number; height: number }): string {
  const outer = `M0 0 H${vw} V${vh} H0 Z`;
  if (!hole || hole.width < 2 || hole.height < 2) return outer;
  return `${outer} M${hole.x} ${hole.y} h${hole.width} v${hole.height} h-${hole.width} Z`;
}

export function createCircleSelect(
  shadow: ShadowRoot,
  hostId: string,
  hooks?: CircleSelectHooks,
): CircleSelectController {
  const styleEl = document.createElement('style');
  styleEl.textContent = `
    .tw-crop-backdrop {
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      cursor: crosshair;
      touch-action: none;
      pointer-events: auto;
      user-select: none;
      -webkit-user-select: none;
    }
    .tw-crop-scrim {
      position: fixed;
      inset: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
    }
    .tw-crop-hover {
      position: fixed;
      display: none;
      box-sizing: border-box;
      border: 1.5px dashed var(--tw-c-accent, #d42675);
      border-radius: 6px;
      background: color-mix(in srgb, var(--tw-c-accent, #d42675) 6%, transparent);
      pointer-events: none;
      transition: left 60ms ease-out, top 60ms ease-out, width 60ms ease-out, height 60ms ease-out;
    }
    .tw-crop-box {
      position: fixed;
      display: none;
      box-sizing: border-box;
      border: 1.5px solid var(--tw-c-accent, #d42675);
      border-radius: 2px;
      pointer-events: none;
    }
    .tw-crop-handle {
      position: absolute;
      width: 10px;
      height: 10px;
      border-style: solid;
      border-color: var(--tw-c-accent, #d42675);
      border-width: 0;
      pointer-events: none;
    }
    .tw-crop-handle-nw { top: -2px; left: -2px; border-top-width: 2.5px; border-left-width: 2.5px; }
    .tw-crop-handle-ne { top: -2px; right: -2px; border-top-width: 2.5px; border-right-width: 2.5px; }
    .tw-crop-handle-sw { bottom: -2px; left: -2px; border-bottom-width: 2.5px; border-left-width: 2.5px; }
    .tw-crop-handle-se { bottom: -2px; right: -2px; border-bottom-width: 2.5px; border-right-width: 2.5px; }
    .tw-crop-dims {
      position: fixed;
      display: none;
      padding: 2px 6px;
      border-radius: 6px;
      background: var(--tw-c-surface, #18181b);
      border: 1px solid var(--tw-c-border, #ffffff24);
      color: var(--tw-c-fg, #ededef);
      box-shadow: var(--tw-c-shadow, 0 8px 24px -6px rgba(0, 0, 0, 0.48));
      font: 500 11px/1.35 ui-monospace, SFMono-Regular, Menlo, monospace;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      pointer-events: none;
    }
    .tw-crop-hint {
      position: fixed;
      top: 16px;
      left: 50%;
      transform: translateX(-50%);
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 6px 10px 6px 12px;
      border-radius: 10px;
      background: var(--tw-c-surface, #18181b);
      border: 1px solid var(--tw-c-border, #ffffff24);
      color: var(--tw-c-fg, #ededef);
      font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
      box-shadow: var(--tw-c-shadow, 0 8px 24px -6px rgba(0, 0, 0, 0.48));
      pointer-events: none;
      transition: opacity 120ms ease-out;
    }
    .tw-crop-hint[data-dragging='true'] {
      opacity: 0;
    }
    .tw-crop-hint kbd {
      padding: 1px 5px;
      border-radius: 6px;
      background: var(--tw-c-kbd-bg, #ffffff0a);
      border: 1px solid var(--tw-c-border, #ffffff24);
      color: var(--tw-c-muted, #a1a1aa);
      font: 500 11px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    @media (prefers-reduced-motion: reduce) {
      .tw-crop-hover,
      .tw-crop-hint {
        transition: none;
      }
    }
  `;
  shadow.append(styleEl);

  let cleanupFn: ((selected: boolean) => void) | null = null;
  let currentTheme: ThemeMode = 'dark';
  let currentAccent = DEFAULT_ACCENT;
  let currentLang: UiLanguage = 'en';

  const findBestSnap = (
    cropRect: SnapRect,
    minScore = 0.72,
  ): { el: Element; rect: SnapRect; score: number } | null => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let best: { el: Element; rect: SnapRect; score: number } | null = null;

    for (const el of document.querySelectorAll(SEMANTIC_SELECTOR)) {
      if (el.id === hostId || el.closest(`#${hostId}`)) continue;
      if (!(el instanceof HTMLElement || el instanceof SVGElement)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 16 || r.height < 16 || r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) {
        continue;
      }
      const boost = HIGH_BOOST_TAGS.has(el.tagName) ? 0.08 : 0.03;
      const score = scoreCircleSnapCandidate(toSnapRect(r), cropRect, {
        viewportWidth: vw,
        viewportHeight: vh,
        semanticBoost: boost,
      });
      if (score >= minScore && (!best || score > best.score)) {
        best = { el, rect: toSnapRect(r), score };
      }
    }
    return best;
  };

  const findHoveredElement = (clientX: number, clientY: number): { el: Element; rect: SnapRect } | null => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const maxArea = vw * vh * 0.65;
    let best: { el: Element; rect: SnapRect; area: number } | null = null;

    for (const el of document.querySelectorAll(SEMANTIC_SELECTOR)) {
      if (el.id === hostId || el.closest(`#${hostId}`)) continue;
      if (!(el instanceof HTMLElement || el instanceof SVGElement)) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 16 || r.height < 16 || r.bottom < 0 || r.top > vh || r.right < 0 || r.left > vw) {
        continue;
      }
      if (clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom) {
        continue;
      }
      const area = r.width * r.height;
      if (area > maxArea) continue;
      if (!best || area < best.area) {
        best = { el, rect: toSnapRect(r), area };
      }
    }
    return best ? { el: best.el, rect: best.rect } : null;
  };

  const teardown = (selected: boolean): void => {
    if (!cleanupFn) return;
    const fn = cleanupFn;
    cleanupFn = null;
    fn(selected);
  };

  const cancel = (notify = false, reason = 'cancelled'): void => {
    teardown(false);
    if (notify && chrome?.runtime?.id) {
      chrome.runtime
        .sendMessage({ type: 'circle-cancelled', reason } satisfies RuntimeMessage)
        .catch(() => {});
    }
  };

  const setLanguage = (lang: UiLanguage): void => {
    currentLang = lang;
  };

  const setTheme = (theme: ThemeMode, accent: string, lang?: UiLanguage): void => {
    currentTheme = theme;
    currentAccent = normalizeHex(accent) ?? DEFAULT_ACCENT;
    if (lang) currentLang = lang;
  };

  const start = (accent: string): void => {
    teardown(false);
    hooks?.onStart?.();

    const color = normalizeHex(accent) ?? currentAccent;
    const palette = themePalette(color, currentTheme);
    const backdrop = document.createElement('div');
    backdrop.className = 'tw-crop-backdrop';
    backdrop.dataset.cropBackdrop = 'true';
    backdrop.style.setProperty('--tw-c-accent', palette.accent);
    backdrop.style.setProperty('--tw-c-accent-hover', palette.accentHover);
    backdrop.style.setProperty('--tw-c-accent-ink', palette.accentInk);
    backdrop.style.setProperty('--tw-c-surface', palette.elevated);
    backdrop.style.setProperty('--tw-c-hover', palette.elevatedHover);
    backdrop.style.setProperty('--tw-c-border', palette.borderStrong);
    backdrop.style.setProperty('--tw-c-fg', palette.foreground);
    backdrop.style.setProperty('--tw-c-muted', palette.muted);
    backdrop.style.setProperty('--tw-c-kbd-bg', palette.surface);
    backdrop.style.setProperty('--tw-c-shadow', palette.popoverShadow);

    const svgNS = 'http://www.w3.org/2000/svg';
    const scrimSvg = document.createElementNS(svgNS, 'svg');
    scrimSvg.setAttribute('class', 'tw-crop-scrim');
    const scrimPathEl = document.createElementNS(svgNS, 'path');
    scrimPathEl.setAttribute('fill-rule', 'evenodd');
    scrimPathEl.setAttribute(
      'fill',
      currentTheme === 'light' ? 'rgba(9, 9, 11, 0.30)' : 'rgba(9, 9, 11, 0.44)',
    );
    scrimPathEl.setAttribute('d', scrimPath(window.innerWidth, window.innerHeight));
    scrimSvg.append(scrimPathEl);

    const hoverEl = document.createElement('div');
    hoverEl.className = 'tw-crop-hover';
    hoverEl.dataset.cropHover = 'true';

    const cropBox = document.createElement('div');
    cropBox.className = 'tw-crop-box';
    cropBox.dataset.cropBox = 'true';
    for (const pos of ['nw', 'ne', 'sw', 'se'] as const) {
      const handle = document.createElement('span');
      handle.className = `tw-crop-handle tw-crop-handle-${pos}`;
      cropBox.append(handle);
    }

    const dimsEl = document.createElement('div');
    dimsEl.className = 'tw-crop-dims';
    dimsEl.dataset.cropDims = 'true';

    const hint = document.createElement('div');
    hint.className = 'tw-crop-hint';
    hint.dataset.cropHint = 'true';
    const hintText = document.createElement('span');
    hintText.textContent = t(currentLang, 'crop.hint');
    const escKey = document.createElement('kbd');
    escKey.textContent = t(currentLang, 'crop.esc');
    hint.append(hintText, escKey);

    backdrop.append(scrimSvg, hoverEl, cropBox, dimsEl, hint);
    shadow.append(backdrop);

    let pointerDown = false;
    let dragging = false;
    let activePointerId: number | null = null;
    let startX = 0;
    let startY = 0;
    let curX = 0;
    let curY = 0;
    let hoverRafId: number | null = null;
    let pendingHoverPoint: { x: number; y: number } | null = null;
    let hoveredTarget: { el: Element; rect: SnapRect } | null = null;

    const currentDragBox = (): SnapRect => {
      const x = Math.round(Math.min(startX, curX));
      const y = Math.round(Math.min(startY, curY));
      const right = Math.round(Math.max(startX, curX));
      const bottom = Math.round(Math.max(startY, curY));
      return {
        left: x,
        top: y,
        right,
        bottom,
        width: right - x,
        height: bottom - y,
      };
    };

    const positionDims = (box: SnapRect): void => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      dimsEl.textContent = `${box.width} × ${box.height}`;
      dimsEl.style.display = 'block';
      const dimsW = dimsEl.offsetWidth || 68;
      const dimsH = dimsEl.offsetHeight || 22;
      const dimsX = clamp(box.right - dimsW, 8, Math.max(8, vw - dimsW - 8));
      const belowY = box.bottom + 8;
      const aboveY = box.top - dimsH - 8;
      const dimsY =
        belowY + dimsH <= vh - 8
          ? belowY
          : aboveY >= 8
            ? aboveY
            : clamp(box.bottom - dimsH - 8, 8, Math.max(8, vh - dimsH - 8));
      dimsEl.style.left = `${dimsX}px`;
      dimsEl.style.top = `${dimsY}px`;
    };

    const paintHover = (target: { el: Element; rect: SnapRect } | null): void => {
      hoveredTarget = target;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      if (!target || dragging) {
        hoverEl.style.display = 'none';
        if (!dragging) scrimPathEl.setAttribute('d', scrimPath(vw, vh));
        return;
      }
      const x = clamp(Math.round(target.rect.left - 3), 0, vw - 2);
      const y = clamp(Math.round(target.rect.top - 3), 0, vh - 2);
      const width = clamp(Math.round(target.rect.width + 6), 2, vw - x);
      const height = clamp(Math.round(target.rect.height + 6), 2, vh - y);
      hoverEl.style.display = 'block';
      hoverEl.style.left = `${x}px`;
      hoverEl.style.top = `${y}px`;
      hoverEl.style.width = `${width}px`;
      hoverEl.style.height = `${height}px`;
      scrimPathEl.setAttribute('d', scrimPath(vw, vh, { x, y, width, height }));
    };

    const paintBox = (box: SnapRect): void => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      cropBox.style.display = 'block';
      cropBox.style.left = `${box.left}px`;
      cropBox.style.top = `${box.top}px`;
      cropBox.style.width = `${box.width}px`;
      cropBox.style.height = `${box.height}px`;
      scrimPathEl.setAttribute(
        'd',
        scrimPath(vw, vh, { x: box.left, y: box.top, width: box.width, height: box.height }),
      );
    };

    const paintDrag = (): void => {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const box = currentDragBox();
      if (box.width < 2 || box.height < 2) {
        cropBox.style.display = 'none';
        dimsEl.style.display = 'none';
        scrimPathEl.setAttribute('d', scrimPath(vw, vh));
        return;
      }
      paintBox(box);
      positionDims(box);
    };

    const submitSelection = (rect: CircleRect, snappedText?: string): void => {
      teardown(true);
      // wait two frames so the crop overlay is completely painted away before capture.
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (!chrome?.runtime?.id) return;
          chrome.runtime
            .sendMessage({
              type: 'circle-selected',
              rect,
              ...(snappedText ? { snappedText } : {}),
            } satisfies RuntimeMessage)
            .catch(() => {});
        });
      });
    };

    const onPointerDown = (event: PointerEvent): void => {
      if (event.button === 2) {
        event.preventDefault();
        cancel(true, 'cancelled.');
        return;
      }
      if (event.button !== 0) return;
      event.preventDefault();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      pointerDown = true;
      dragging = false;
      activePointerId = event.pointerId;
      startX = clamp(event.clientX, 0, vw);
      startY = clamp(event.clientY, 0, vh);
      curX = startX;
      curY = startY;
      try {
        backdrop.setPointerCapture(event.pointerId);
      } catch {
        // ignore if pointer capture is unavailable in synthetic tests
      }
    };

    const onPointerMove = (event: PointerEvent): void => {
      if (!pointerDown) {
        pendingHoverPoint = { x: event.clientX, y: event.clientY };
        if (hoverRafId === null) {
          hoverRafId = requestAnimationFrame(() => {
            hoverRafId = null;
            if (!pendingHoverPoint || pointerDown) return;
            paintHover(findHoveredElement(pendingHoverPoint.x, pendingHoverPoint.y));
          });
        }
        return;
      }
      if (event.pointerId !== activePointerId) return;
      event.preventDefault();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      curX = clamp(event.clientX, 0, vw);
      curY = clamp(event.clientY, 0, vh);
      if (!dragging && Math.hypot(curX - startX, curY - startY) >= DRAG_THRESHOLD_PX) {
        dragging = true;
        hoverEl.style.display = 'none';
        hint.dataset.dragging = 'true';
      }
      if (dragging) paintDrag();
    };

    const onPointerUp = (event: PointerEvent): void => {
      if (!pointerDown || event.pointerId !== activePointerId) return;
      event.preventDefault();
      pointerDown = false;
      try {
        backdrop.releasePointerCapture(event.pointerId);
      } catch {
        // ignore
      }
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      curX = clamp(event.clientX, 0, vw);
      curY = clamp(event.clientY, 0, vh);

      if (dragging) {
        const box = currentDragBox();
        if (box.width < MIN_CROP_PX || box.height < MIN_CROP_PX) {
          cancel(true, t(currentLang, 'crop.tooSmall'));
          return;
        }
        const snap = findBestSnap(box, 0.72);
        const snappedText = snap ? extractCleanElementText(snap.el) : undefined;
        submitSelection(
          {
            x: box.left,
            y: box.top,
            width: Math.max(MIN_CROP_PX, box.width),
            height: Math.max(MIN_CROP_PX, box.height),
            viewportWidth: vw,
            viewportHeight: vh,
          },
          snappedText,
        );
        return;
      }

      const target = hoveredTarget ?? findHoveredElement(startX, startY);
      if (!target) {
        cancel(true, t(currentLang, 'crop.tooSmall'));
        return;
      }
      const pad = 4;
      const x = clamp(Math.round(target.rect.left - pad), 0, Math.max(0, vw - MIN_CROP_PX));
      const y = clamp(Math.round(target.rect.top - pad), 0, Math.max(0, vh - MIN_CROP_PX));
      const right = clamp(Math.round(target.rect.right + pad), x + MIN_CROP_PX, vw);
      const bottom = clamp(Math.round(target.rect.bottom + pad), y + MIN_CROP_PX, vh);
      const snappedText = extractCleanElementText(target.el);
      submitSelection(
        {
          x,
          y,
          width: Math.max(MIN_CROP_PX, right - x),
          height: Math.max(MIN_CROP_PX, bottom - y),
          viewportWidth: vw,
          viewportHeight: vh,
        },
        snappedText,
      );
    };

    const onPointerCancel = (event: PointerEvent): void => {
      if (!pointerDown || event.pointerId !== activePointerId) return;
      cancel(true, 'cancelled.');
    };

    const onContextMenu = (event: MouseEvent): void => {
      event.preventDefault();
      cancel(true, 'cancelled.');
    };

    const onKeyDown = (event: KeyboardEvent): void => {
      if (!event.isTrusted) return;
      if (!chrome?.runtime?.id) {
        cancel(false);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        cancel(true, 'cancelled.');
      }
    };

    const onBlur = (): void => {
      cancel(true, 'cancelled.');
    };

    backdrop.addEventListener('pointerdown', onPointerDown);
    backdrop.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', onPointerUp, true);
    window.addEventListener('pointercancel', onPointerCancel, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);

    cleanupFn = (selected: boolean) => {
      if (hoverRafId !== null) cancelAnimationFrame(hoverRafId);
      backdrop.removeEventListener('pointerdown', onPointerDown);
      backdrop.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', onPointerUp, true);
      window.removeEventListener('pointercancel', onPointerCancel, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
      backdrop.remove();
      hooks?.onEnd?.(selected);
    };
  };

  return {
    start,
    setTheme,
    setLanguage,
    cancel,
    isActive: () => cleanupFn !== null,
  };
}
