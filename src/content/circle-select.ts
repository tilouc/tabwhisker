// Circle-to-Select / freehand lasso with OpenClicky-inspired DOM snapping.
// draws a crisp SVG freehand trail inside tabwhisker's closed shadow root,
// previews the snapped semantic DOM element live, extracts clean text (never
// reading passwords), and passes exact bounds to the worker for cropped capture.

import { isSensitiveField } from '~/shared/autofill';
import { scoreCircleSnapCandidate, type SnapRect } from '~/shared/guidance';
import type { CircleRect, RuntimeMessage } from '~/shared/protocol';
import { extractSafetyMeta } from './snapshot';

export interface CircleSelectController {
  start(accent: string): void;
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

function toSnapRect(r: DOMRect): SnapRect {
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
}

function extractCleanElementText(el: Element): string {
  // never scrape password or payment inputs into context text
  if (el instanceof HTMLElement && isSensitiveField(extractSafetyMeta(el))) return '';
  if (el.querySelector('input[type="password"]')) {
    const clone = el.cloneNode(true) as Element;
    clone.querySelectorAll('input[type="password"], script, style, noscript').forEach((n) => n.remove());
    return (clone.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 800);
  }
  const raw = (el instanceof HTMLElement ? el.innerText : el.textContent) ?? '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, 800);
}

export function createCircleSelect(shadow: ShadowRoot, hostId: string): CircleSelectController {
  const styleEl = document.createElement('style');
  styleEl.textContent = `
    .tw-circle-backdrop {
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      background: rgba(11, 11, 14, 0.24);
      cursor: crosshair;
      user-select: none;
      -webkit-user-select: none;
    }
    .tw-circle-hint {
      position: fixed;
      top: 16px;
      left: 50%;
      transform: translateX(-50%);
      padding: 6px 13px;
      border-radius: 9px;
      background: #141419;
      border: 1px solid var(--tw-c-accent, #dd2f7f);
      color: #f4f4f6;
      font: 500 11.5px/1.35 system-ui, -apple-system, sans-serif;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
      pointer-events: none;
    }
    .tw-circle-svg {
      position: fixed;
      inset: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
    }
    .tw-circle-snap {
      position: fixed;
      display: none;
      box-sizing: border-box;
      border: 2px solid var(--tw-c-accent, #dd2f7f);
      border-radius: 8px;
      background: color-mix(in srgb, var(--tw-c-accent, #dd2f7f) 14%, transparent);
      box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.35);
      pointer-events: none;
      transition: left 55ms ease-out, top 55ms ease-out, width 55ms ease-out, height 55ms ease-out;
    }
  `;
  shadow.append(styleEl);

  let cleanupFn: (() => void) | null = null;

  const findBestSnap = (lasso: SnapRect): { el: Element; rect: SnapRect; score: number } | null => {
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
      const score = scoreCircleSnapCandidate(toSnapRect(r), lasso, {
        viewportWidth: vw,
        viewportHeight: vh,
        semanticBoost: boost,
      });
      if (score >= 0.62 && (!best || score > best.score)) {
        best = { el, rect: toSnapRect(r), score };
      }
    }
    return best;
  };

  const cancel = (notify = false, reason = 'cancelled'): void => {
    if (cleanupFn) {
      const fn = cleanupFn;
      cleanupFn = null;
      fn();
    }
    if (notify && chrome?.runtime?.id) {
      chrome.runtime
        .sendMessage({ type: 'circle-cancelled', reason } satisfies RuntimeMessage)
        .catch(() => {});
    }
  };

  const start = (accent: string): void => {
    cancel(false);

    const color = accent || '#dd2f7f';
    const backdrop = document.createElement('div');
    backdrop.className = 'tw-circle-backdrop';
    backdrop.style.setProperty('--tw-c-accent', color);

    const hint = document.createElement('div');
    hint.className = 'tw-circle-hint';
    hint.textContent = 'circle or drag around anything to ask · esc to cancel';

    const snapEl = document.createElement('div');
    snapEl.className = 'tw-circle-snap';

    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('class', 'tw-circle-svg');
    const path = document.createElementNS(svgNS, 'path');
    path.setAttribute('fill', `${color}22`);
    path.setAttribute('stroke', color);
    path.setAttribute('stroke-width', '2.5');
    path.setAttribute('stroke-linecap', 'round');
    path.setAttribute('stroke-linejoin', 'round');
    svg.append(path);

    backdrop.append(svg, snapEl, hint);
    shadow.append(backdrop);

    let drawing = false;
    const points: { x: number; y: number }[] = [];
    let currentSnap: { el: Element; rect: SnapRect; score: number } | null = null;

    const lassoBounds = (): SnapRect => {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of points) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
      return {
        left: minX,
        top: minY,
        right: maxX,
        bottom: maxY,
        width: Math.max(0, maxX - minX),
        height: Math.max(0, maxY - minY),
      };
    };

    const renderPath = (): void => {
      if (!points.length) return;
      const d = points
        .map((p, idx) => `${idx === 0 ? 'M' : 'L'}${Math.round(p.x)} ${Math.round(p.y)}`)
        .join(' ');
      path.setAttribute('d', points.length > 2 ? `${d} Z` : d);

      const bounds = lassoBounds();
      if (bounds.width >= 16 && bounds.height >= 16) {
        currentSnap = findBestSnap(bounds);
        if (currentSnap) {
          snapEl.style.display = 'block';
          snapEl.style.left = `${Math.round(currentSnap.rect.left - 4)}px`;
          snapEl.style.top = `${Math.round(currentSnap.rect.top - 4)}px`;
          snapEl.style.width = `${Math.round(currentSnap.rect.width + 8)}px`;
          snapEl.style.height = `${Math.round(currentSnap.rect.height + 8)}px`;
        } else {
          snapEl.style.display = 'none';
        }
      }
    };

    const onPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0) return;
      event.preventDefault();
      drawing = true;
      points.length = 0;
      points.push({ x: event.clientX, y: event.clientY });
      renderPath();
    };

    const onPointerMove = (event: PointerEvent): void => {
      if (!drawing) return;
      event.preventDefault();
      const prev = points[points.length - 1];
      if (prev && Math.hypot(event.clientX - prev.x, event.clientY - prev.y) < 4) return;
      points.push({ x: event.clientX, y: event.clientY });
      renderPath();
    };

    const onPointerUp = (event: PointerEvent): void => {
      if (!drawing) return;
      event.preventDefault();
      drawing = false;
      points.push({ x: event.clientX, y: event.clientY });
      const raw = lassoBounds();
      const snap = currentSnap ?? (raw.width >= 16 && raw.height >= 16 ? findBestSnap(raw) : null);

      cancel(false);

      if (raw.width < 12 || raw.height < 12) {
        if (chrome?.runtime?.id) {
          chrome.runtime
            .sendMessage({
              type: 'circle-cancelled',
              reason: 'selection too small — circle or drag around an area.',
            } satisfies RuntimeMessage)
            .catch(() => {});
        }
        return;
      }

      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const pad = 8;
      const chosen = snap ? snap.rect : raw;
      const x = Math.max(0, Math.round(chosen.left - pad));
      const y = Math.max(0, Math.round(chosen.top - pad));
      const width = Math.min(vw - x, Math.round(chosen.width + pad * 2));
      const height = Math.min(vh - y, Math.round(chosen.height + pad * 2));
      const snappedText = snap ? extractCleanElementText(snap.el) : undefined;

      const rect: CircleRect = {
        x,
        y,
        width: Math.max(12, width),
        height: Math.max(12, height),
        viewportWidth: vw,
        viewportHeight: vh,
      };

      // wait two frames so the lasso overlay is completely gone before screenshot capture.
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

    const onKeyDown = (event: KeyboardEvent): void => {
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

    backdrop.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove, true);
    window.addEventListener('pointerup', onPointerUp, true);
    window.addEventListener('keydown', onKeyDown, true);

    cleanupFn = () => {
      backdrop.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove, true);
      window.removeEventListener('pointerup', onPointerUp, true);
      window.removeEventListener('keydown', onKeyDown, true);
      backdrop.remove();
    };
  };

  return {
    start,
    cancel,
    isActive: () => cleanupFn !== null,
  };
}
