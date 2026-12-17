// Glowing control screen border rendered around the active tab while Tabwhisker's
// browser agent is operating on the page (defaults to Tabwhisker's accent color).
//
// Mounted inside Tabwhisker's closed Shadow DOM: pointer-events: none, hidden from
// accessibility (`aria-hidden="true"`), fades out cleanly for screenshots, respects
// `prefers-reduced-motion`, and removes itself automatically if the extension unloads.

import { DEFAULT_ACCENT, hexToRgb, mix, normalizeHex, themePalette } from '~/shared/accent';
import type { ThemeMode } from '~/shared/settings';

export type PageBorderState = 'on' | 'hidden' | 'off';

export interface ActionHighlightRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface PageBorderController {
  setState(state: PageBorderState, label?: string, color?: string): Promise<void>;
  setTheme(theme: ThemeMode, accent: string): void;
  setConcealed(concealed: boolean): void;
  flashAction(rect: ActionHighlightRect, label?: string): void;
  isActive(): boolean;
  destroy(): void;
}

const BORDER_CSS = `
  .tw-agent-border {
    --tw-border-rgb: 212, 38, 117;
    --tw-border-deep-rgb: 178, 32, 98;
    --tw-border-dot: #d42675;
    position: fixed;
    inset: 0;
    z-index: 2147483645;
    pointer-events: none;
    contain: strict;
    opacity: 0;
    transition: opacity 180ms ease;
    display: none;
  }
  .tw-agent-border[data-state='on'] {
    display: block;
    opacity: 1;
  }
  .tw-agent-border[data-state='hidden'] {
    display: block;
    opacity: 0;
  }
  .tw-agent-border[data-concealed='true'] {
    opacity: 0 !important;
    transition: none !important;
  }
  .tw-agent-border-pulse {
    position: absolute;
    inset: 0;
    box-shadow: inset 0 0 0 2px rgba(var(--tw-border-rgb), 0.7);
  }
  @media (prefers-reduced-motion: reduce) {
    .tw-agent-border { transition: none; }
  }
  .tw-agent-pill {
    position: absolute;
    bottom: 12px;
    left: 50%;
    transform: translateX(-50%);
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 3px 10px;
    border-radius: 6px;
    background: var(--tw-pb-surface, #18181b);
    border: 1px solid var(--tw-pb-border, #ffffff24);
    box-shadow: var(--tw-pb-shadow, 0 8px 24px -6px rgba(0, 0, 0, 0.48));
    color: var(--tw-pb-fg, #ededef);
    font: 500 11px/1.2 -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif;
  }
  .tw-agent-dot {
    width: 6px;
    height: 6px;
    border-radius: 999px;
    background: var(--tw-border-dot);
  }
  .tw-action-highlight {
    position: fixed;
    z-index: 2147483646;
    pointer-events: none;
    border: 1.5px solid var(--tw-pb-accent, #d42675);
    border-radius: 6px;
    background: color-mix(in srgb, var(--tw-pb-accent, #d42675) 8%, transparent);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--tw-pb-accent, #d42675) 22%, transparent);
    opacity: 0;
    display: none;
    transition: opacity 140ms ease;
    box-sizing: border-box;
  }
  .tw-action-highlight[data-visible='true'] {
    display: block;
    opacity: 1;
  }
  .tw-action-highlight[data-concealed='true'] {
    opacity: 0 !important;
    transition: none !important;
  }
  .tw-action-highlight-badge {
    position: absolute;
    top: -19px;
    left: -2px;
    padding: 1px 6px;
    border-radius: 4px;
    background: var(--tw-pb-accent, #d42675);
    color: var(--tw-pb-accent-ink, #ffffff);
    font: 600 10px/1.3 -apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif;
    white-space: nowrap;
    max-width: 180px;
    overflow: hidden;
    text-overflow: ellipsis;
    box-shadow: 0 2px 8px rgba(0, 0, 0, 0.28);
  }
  @media (prefers-reduced-motion: reduce) {
    .tw-action-highlight { transition: none; }
  }
`;

export function createPageBorder(shadow: ShadowRoot): PageBorderController {
  const style = document.createElement('style');
  style.textContent = BORDER_CSS;

  const root = document.createElement('div');
  root.className = 'tw-agent-border';
  root.setAttribute('aria-hidden', 'true');
  root.setAttribute('data-tabwhisker-border', 'true');
  root.dataset.state = 'off';

  const pulse = document.createElement('div');
  pulse.className = 'tw-agent-border-pulse';

  const pill = document.createElement('div');
  pill.className = 'tw-agent-pill';
  const dot = document.createElement('span');
  dot.className = 'tw-agent-dot';
  const pillText = document.createElement('span');
  pillText.textContent = 'tabwhisker working';
  pill.append(dot, pillText);

  root.append(pulse, pill);

  const highlightBox = document.createElement('div');
  highlightBox.className = 'tw-action-highlight';
  highlightBox.setAttribute('aria-hidden', 'true');
  highlightBox.setAttribute('data-tabwhisker-border', 'true');
  const highlightBadge = document.createElement('span');
  highlightBadge.className = 'tw-action-highlight-badge';
  highlightBox.append(highlightBadge);

  shadow.append(style, root, highlightBox);

  let currentState: PageBorderState = 'off';
  let aliveCheckTimer: number | null = null;
  let highlightTimer: number | null = null;

  const applyBorderColor = (rawHex?: string): void => {
    const resolved = normalizeHex(rawHex ?? '') ?? DEFAULT_ACCENT;
    const base = hexToRgb(resolved) ?? hexToRgb(DEFAULT_ACCENT)!;
    const deep = hexToRgb(mix(resolved, '#000000', 0.16)) ?? base;
    const dot = mix(resolved, '#ffffff', 0.24);
    root.style.setProperty('--tw-border-rgb', `${base.r}, ${base.g}, ${base.b}`);
    root.style.setProperty('--tw-border-deep-rgb', `${deep.r}, ${deep.g}, ${deep.b}`);
    root.style.setProperty('--tw-border-dot', dot);
  };
  const setTheme = (theme: ThemeMode, accent: string): void => {
    const palette = themePalette(accent, theme);
    root.style.setProperty('--tw-pb-surface', palette.elevated);
    root.style.setProperty('--tw-pb-fg', palette.foreground);
    root.style.setProperty('--tw-pb-border', palette.borderStrong);
    root.style.setProperty('--tw-pb-shadow', palette.popoverShadow);
    highlightBox.style.setProperty('--tw-pb-accent', palette.accent);
    highlightBox.style.setProperty('--tw-pb-accent-ink', palette.accentInk);
  };
  applyBorderColor(DEFAULT_ACCENT);
  setTheme('dark', DEFAULT_ACCENT);

  const clearHighlight = (): void => {
    if (highlightTimer !== null) {
      window.clearTimeout(highlightTimer);
      highlightTimer = null;
    }
    delete highlightBox.dataset.visible;
  };

  const stopAliveCheck = (): void => {
    if (aliveCheckTimer !== null) {
      window.clearInterval(aliveCheckTimer);
      aliveCheckTimer = null;
    }
  };

  const turnOffImmediate = (): void => {
    currentState = 'off';
    root.dataset.state = 'off';
    stopAliveCheck();
    clearHighlight();
  };

  const onPageHide = (): void => {
    turnOffImmediate();
  };
  window.addEventListener('pagehide', onPageHide);

  const ensureAliveCheck = (): void => {
    if (aliveCheckTimer !== null) return;
    aliveCheckTimer = window.setInterval(() => {
      if (!globalThis.chrome?.runtime?.id) {
        turnOffImmediate();
      }
    }, 2000);
  };

  return {
    async setState(state: PageBorderState, label?: string, color?: string): Promise<void> {
      if (color) applyBorderColor(color);
      if (label && label.trim()) {
        pillText.textContent = label.trim().slice(0, 64);
      }
      if (state === 'off') {
        turnOffImmediate();
        return;
      }
      if (state === 'on') {
        currentState = 'on';
        root.dataset.state = 'on';
        ensureAliveCheck();
        return;
      }
      // 'hidden': fade smoothly before screenshot
      if (currentState !== 'on') {
        root.dataset.state = 'hidden';
        return;
      }
      currentState = 'hidden';
      if (document.visibilityState === 'hidden') {
        root.dataset.state = 'hidden';
        return;
      }
      root.dataset.state = 'hidden';
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          requestAnimationFrame(() => resolve());
        };
        root.addEventListener('transitionend', finish, { once: true });
        window.setTimeout(finish, 200);
      });
    },

    setTheme,

    setConcealed(concealed: boolean): void {
      if (concealed) {
        root.dataset.concealed = 'true';
        highlightBox.dataset.concealed = 'true';
      } else {
        delete root.dataset.concealed;
        delete highlightBox.dataset.concealed;
      }
    },

    flashAction(rect: ActionHighlightRect, label?: string): void {
      if (rect.width < 2 || rect.height < 2) return;
      clearHighlight();
      const pad = 2;
      const vw = window.innerWidth || 1280;
      const vh = window.innerHeight || 800;
      const left = Math.max(0, Math.min(vw - 8, rect.left - pad));
      const top = Math.max(0, Math.min(vh - 8, rect.top - pad));
      const width = Math.max(8, Math.min(vw - left, rect.width + pad * 2));
      const height = Math.max(8, Math.min(vh - top, rect.height + pad * 2));
      highlightBox.style.left = `${Math.round(left)}px`;
      highlightBox.style.top = `${Math.round(top)}px`;
      highlightBox.style.width = `${Math.round(width)}px`;
      highlightBox.style.height = `${Math.round(height)}px`;
      const cleanLabel = (label ?? '').trim().slice(0, 40);
      if (cleanLabel) {
        highlightBadge.textContent = cleanLabel;
        highlightBadge.style.display = 'block';
        highlightBadge.style.top = top < 24 ? `${Math.round(height) + 3}px` : '-19px';
      } else {
        highlightBadge.style.display = 'none';
      }
      highlightBox.dataset.visible = 'true';
      highlightTimer = window.setTimeout(() => {
        highlightTimer = null;
        delete highlightBox.dataset.visible;
      }, 1_200);
    },

    isActive(): boolean {
      return currentState === 'on';
    },

    destroy(): void {
      window.removeEventListener('pagehide', onPageHide);
      turnOffImmediate();
      root.remove();
      highlightBox.remove();
      style.remove();
    },
  };
}
