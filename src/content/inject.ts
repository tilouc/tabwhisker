// the floating window host and toggle shortcut.
//
// injected passively on http(s) pages so the toggle-window shortcut works
// immediately without mounting any visible DOM. the react iframe itself is
// mounted lazily only the first time the user actually opens the floating
// window, keeping idle memory and page footprint at zero.

import { windowPalette } from '~/shared/accent';
import { CONSENT_KEY, hasValidConsent } from '~/shared/consent';
import {
  FRAME_CHANNEL,
  isFrameMessage,
  type AckReply,
  type ContentReadyReply,
  type GestureMode,
  type HostMessage,
  type PageContextReply,
  type RuntimeMessage,
} from '~/shared/protocol';
import {
  coerceSettings,
  createWindowGeometry,
  DEFAULT_SETTINGS,
  resizeGeometry,
  SETTINGS_KEY,
  type Geometry,
  type ResizeEdge,
  type ThemeMode,
} from '~/shared/settings';
import {
  DEFAULT_SHORTCUTS,
  matchesShortcut,
  type ShortcutMap,
} from '~/shared/shortcuts';
import { extractStructuredPageContext } from './snapshot';

const HOST_ID = 'tabwhisker-host';
const GEOMETRY_KEY = 'geometry';
const SAVE_DELAY_MS = 400;

declare global {
  interface Window {
    __tabwhiskerInjected?: boolean;
    __tabwhiskerOwnHost?: HTMLElement;
  }
}

const isExtensionFrame =
  location.protocol === 'chrome-extension:' || location.protocol === 'chrome:';
const isTopFrame = (() => {
  try {
    return window === window.top;
  } catch {
    return false;
  }
})();

// the worker re-runs this file on every navigation and tab switch, which is the
// cheapest way to be sure it is there. running twice must be harmless.
if (isExtensionFrame || window.__tabwhiskerInjected) {
  // already set up or extension-owned frame; nothing to do.
} else {
  if (isTopFrame) setupTopFrame();
  else setupSubframe();
  window.__tabwhiskerInjected = true;
}

function createMountNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * lightweight subframe bridge: mounts zero DOM and only forwards the
 * toggle-window shortcut when focus is inside a subframe.
 */
function setupSubframe(): void {
  let shortcuts: ShortcutMap = { ...DEFAULT_SHORTCUTS };
  const isRuntimeAlive = (): boolean => Boolean(chrome?.runtime?.id);

  void chrome.storage.local
    .get(SETTINGS_KEY)
    .then((stored) => {
      if (stored[SETTINGS_KEY]) {
        shortcuts = coerceSettings(stored[SETTINGS_KEY]).shortcuts;
      }
    })
    .catch(() => {});

  chrome.storage.onChanged?.addListener((changes, areaName) => {
    if (areaName !== 'local' || !(SETTINGS_KEY in changes)) return;
    const raw = changes[SETTINGS_KEY]?.newValue;
    shortcuts = raw ? coerceSettings(raw).shortcuts : DEFAULT_SETTINGS.shortcuts;
  });

  const onPageKeyDown = (event: KeyboardEvent): void => {
    if (!event.isTrusted) return;
    if (!isRuntimeAlive()) {
      window.removeEventListener('keydown', onPageKeyDown, true);
      return;
    }
    if (event.repeat) return;
    if (!event.ctrlKey && !event.altKey && !event.metaKey) return;

    const binding = shortcuts.toggleWindow;
    if (binding && matchesShortcut(event, binding)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      chrome.runtime
        .sendMessage({ type: 'shortcut-triggered', action: 'toggleWindow' } satisfies RuntimeMessage)
        .catch(() => {});
    }
  };
  window.addEventListener('keydown', onPageKeyDown, true);
}

function mountPopoverHost(host: HTMLDivElement): () => void {
  // use native Popover API (`popover="manual"`) when available so tabwhisker's
  // floating window paints in Chrome's top-layer above native `<dialog>.showModal()`.
  host.style.cssText =
    'all: initial; position: fixed; inset: 0; width: 0; height: 0; margin: 0; padding: 0; border: 0; background: transparent; overflow: visible; pointer-events: none;';
  const supportsPopover = typeof host.showPopover === 'function';
  if (supportsPopover) {
    host.setAttribute('popover', 'manual');
  }
  const attachHost = (): void => {
    if (!host.isConnected) {
      (document.documentElement ?? document.body)?.append(host);
    }
  };
  attachHost();

  const promote = (): void => {
    attachHost();
    if (!supportsPopover || !host.isConnected) return;
    try {
      const isOpenPopover = host.matches(':popover-open');
      let hasForeignTopLayer = Boolean(document.querySelector('dialog[open]'));
      if (!hasForeignTopLayer) {
        try {
          for (const el of document.querySelectorAll(':popover-open')) {
            if (el !== host) {
              hasForeignTopLayer = true;
              break;
            }
          }
        } catch {
          // ignore
        }
      }
      if (!isOpenPopover) {
        host.showPopover();
      } else if (hasForeignTopLayer) {
        host.hidePopover();
        host.showPopover();
      }
    } catch {
      // keep standard fixed-positioning fallback if top-layer promotion throws.
    }
  };

  promote();
  if (document.readyState === 'loading') {
    document.addEventListener(
      'DOMContentLoaded',
      () => {
        promote();
      },
      { once: true },
    );
  }
  return promote;
}

function setupTopFrame(): void {
  let consented = false;
  let consentHydrated = false;
  let saveTimer: number | undefined;
  const isRuntimeAlive = (): boolean => Boolean(chrome?.runtime?.id);
  const currentViewport = () => ({ width: window.innerWidth, height: window.innerHeight });

  const ensureConsented = async (): Promise<boolean> => {
    if (consentHydrated) return consented;
    const stored = await chrome.storage.local
      .get(CONSENT_KEY)
      .catch(() => ({} as Record<string, unknown>));
    consented = hasValidConsent(stored[CONSENT_KEY]);
    consentHydrated = true;
    return consented;
  };

  const geom = createWindowGeometry(undefined, (preferred) => {
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = undefined;
      if (!isRuntimeAlive() || !consented) return;
      void chrome.storage.local.set({ [GEOMETRY_KEY]: preferred });
    }, SAVE_DELAY_MS);
  });
  let shortcuts: ShortcutMap = { ...DEFAULT_SHORTCUTS };

  // remove only our own previous host (isolated-world ref), never a page element with the same id.
  window.__tabwhiskerOwnHost?.remove();

  const host = document.createElement('div');
  host.id = HOST_ID;
  window.__tabwhiskerOwnHost = host;
  const shadow = host.attachShadow({ mode: 'closed' });

  const frame = document.createElement('div');
  frame.className = 'window';

  const panelUrl = chrome.runtime.getURL('panel.html');
  // with manifest `use_dynamic_url: true`, Chrome may deliver postMessages from
  // either the static extension origin or the per-session dynamic origin.
  const allowedFrameOrigins = new Set<string>();
  try {
    allowedFrameOrigins.add(new URL(panelUrl).origin);
  } catch {
    // ignore malformed URL
  }
  if (panelUrl.startsWith('chrome-extension://') && chrome.runtime.id) {
    allowedFrameOrigins.add(`chrome-extension://${chrome.runtime.id}`);
  }
  let activeFrameOrigin =
    (panelUrl.startsWith('chrome-extension://') && chrome.runtime.id
      ? `chrome-extension://${chrome.runtime.id}`
      : [...allowedFrameOrigins][0]) ?? '*';

  let iframe: HTMLIFrameElement | null = null;
  let frameReady = false;
  let registeredNonce: string | null = null;
  let registerInFlight: Promise<string | null> | null = null;

  const registerFreshNonce = (): Promise<string | null> => {
    const nonce = createMountNonce();
    const task = (async (): Promise<string | null> => {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (!isRuntimeAlive()) return null;
        const reply = (await chrome.runtime
          .sendMessage({ type: 'register-panel-mount', nonce } satisfies RuntimeMessage)
          .catch(() => null)) as AckReply | null;
        if (reply?.ok) {
          registeredNonce = nonce;
          return nonce;
        }
        await new Promise((resolve) => setTimeout(resolve, 80));
      }
      return null;
    })();
    registerInFlight = task;
    void task.finally(() => {
      if (registerInFlight === task) registerInFlight = null;
    });
    return task;
  };

  const ensureIframe = (): HTMLIFrameElement => {
    if (iframe) return iframe;
    registeredNonce = null;
    void registerFreshNonce();
    const node = document.createElement('iframe');
    node.src = panelUrl;
    node.title = 'tabwhisker';
    node.allow = 'clipboard-write';
    frame.append(node);
    iframe = node;
    return node;
  };

  const sheet = document.createElement('div');
  sheet.className = 'sheet';

  const style = document.createElement('style');
  style.textContent = `
    :host { all: initial; pointer-events: none; }
    .window {
      box-sizing: border-box;
      position: fixed;
      z-index: 2147483646;
      border-radius: 16px;
      border: 0;
      overflow: hidden;
      box-shadow: var(--tw-win-shadow, 0 0 0 1px #00141a40, 0 22px 50px -12px #00141a80, 0 4px 12px #00141a2e);
      background: var(--tw-win-bg, #024552);
      display: none;
      opacity: 0;
      transform: translateY(6px) scale(0.98);
      contain: layout paint;
      pointer-events: auto;
      transition:
        opacity 120ms cubic-bezier(0.4, 0, 1, 1),
        transform 120ms cubic-bezier(0.4, 0, 1, 1),
        background-color 180ms ease,
        border-color 180ms ease;
    }
    .window[data-mounted='true'] { display: block; }
    .window[data-open='true'] {
      display: block;
      opacity: var(--tw-win-opacity, 1);
      transform: translateY(0) scale(1);
      transition:
        opacity 180ms cubic-bezier(0.22, 1, 0.36, 1),
        transform 180ms cubic-bezier(0.22, 1, 0.36, 1),
        background-color 180ms ease,
        border-color 180ms ease;
    }
    @media (prefers-reduced-motion: reduce) {
      .window {
        transform: none !important;
        transition: opacity 0.01ms linear !important;
      }
      .window[data-open='true'] {
        transform: none !important;
        transition: opacity 0.01ms linear !important;
      }
    }
    .window[data-theme='light'] iframe {
      color-scheme: light;
    }
    iframe {
      position: relative;
      z-index: 1;
      display: block;
      width: 100%;
      height: 100%;
      border: 0;
      color-scheme: dark;
    }
    /* resize grips live outside .window so the 6px outer strip is never clipped
       by overflow: hidden, and only 4px sits inside so scrollbars stay usable. */
    .grips {
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      pointer-events: none;
      display: none;
    }
    .grips[data-open='true'] { display: block; }
    .resize-handle {
      position: fixed;
      z-index: 1;
      pointer-events: auto;
      touch-action: none;
    }
    .resize-handle-n,
    .resize-handle-s { cursor: ns-resize; }
    .resize-handle-e,
    .resize-handle-w { cursor: ew-resize; }
    .resize-handle-nw,
    .resize-handle-se { z-index: 2; cursor: nwse-resize; }
    .resize-handle-ne,
    .resize-handle-sw { z-index: 2; cursor: nesw-resize; }
    /* laid over the page while dragging, so the pointer keeps reaching us even
       once it has left the window or sweeps across an iframe. */
    .sheet {
      position: fixed;
      inset: 0;
      z-index: 2147483645;
      display: none;
      cursor: grabbing;
      pointer-events: auto;
    }
    .sheet[data-active='true'] { display: block; }
    .sheet[data-mode='resize'] { cursor: nwse-resize; }
    .sheet[data-resizing='true'] ~ .window iframe { pointer-events: none; }
  `;

  const gripsContainer = document.createElement('div');
  gripsContainer.className = 'grips';
  shadow.append(style, sheet, frame, gripsContainer);
  const promoteHostToTopLayer = mountPopoverHost(host);

  // ------------------------------------------------------------- geometry

  const GRIP_OUTSIDE = 6;
  const GRIP_INSIDE = 4;
  const GRIP_CORNER = 20;
  const gripElements: { edge: ResizeEdge; el: HTMLDivElement }[] = [];

  const paintGrips = (shown: Geometry): void => {
    const { x, y, width, height } = shown;
    for (const { edge, el } of gripElements) {
      const isCorner = edge.length > 1;
      let l = x + GRIP_CORNER - GRIP_OUTSIDE;
      let t = y + GRIP_CORNER - GRIP_OUTSIDE;
      let w = Math.max(0, width - 2 * (GRIP_CORNER - GRIP_OUTSIDE));
      let h = Math.max(0, height - 2 * (GRIP_CORNER - GRIP_OUTSIDE));
      if (isCorner) {
        w = GRIP_CORNER;
        h = GRIP_CORNER;
        l = edge.includes('w') ? x - GRIP_OUTSIDE : x + width + GRIP_OUTSIDE - GRIP_CORNER;
        t = edge.includes('n') ? y - GRIP_OUTSIDE : y + height + GRIP_OUTSIDE - GRIP_CORNER;
      } else if (edge === 'n' || edge === 's') {
        h = GRIP_OUTSIDE + GRIP_INSIDE;
        t = edge === 'n' ? y - GRIP_OUTSIDE : y + height - GRIP_INSIDE;
      } else {
        w = GRIP_OUTSIDE + GRIP_INSIDE;
        l = edge === 'w' ? x - GRIP_OUTSIDE : x + width - GRIP_INSIDE;
      }
      el.style.left = `${l}px`;
      el.style.top = `${t}px`;
      el.style.width = `${w}px`;
      el.style.height = `${h}px`;
    }
  };

  const paint = (): void => {
    const shown = geom.displayed;
    frame.style.left = `${shown.x}px`;
    frame.style.top = `${shown.y}px`;
    frame.style.width = `${shown.width}px`;
    frame.style.height = `${shown.height}px`;
    frame.style.setProperty('--tw-win-opacity', String(shown.opacity));
    paintGrips(shown);
  };

  const applyWindowTheme = (theme: ThemeMode, accent: string): void => {
    const palette = windowPalette(accent, theme);
    frame.dataset.theme = theme;
    frame.style.setProperty('--tw-win-bg', palette.bg);
    frame.style.setProperty('--tw-win-shadow', palette.windowShadow);
  };
  applyWindowTheme('dark', DEFAULT_SETTINGS.accent);

  const tellFrame = (message: HostMessage): void => {
    if (!frameReady || !iframe) return;
    iframe.contentWindow?.postMessage(message, activeFrameOrigin);
  };

  const RESIZE_HANDLES: readonly { edge: ResizeEdge; cursor: string }[] = [
    { edge: 'n', cursor: 'ns-resize' },
    { edge: 's', cursor: 'ns-resize' },
    { edge: 'e', cursor: 'ew-resize' },
    { edge: 'w', cursor: 'ew-resize' },
    { edge: 'nw', cursor: 'nwse-resize' },
    { edge: 'ne', cursor: 'nesw-resize' },
    { edge: 'sw', cursor: 'nesw-resize' },
    { edge: 'se', cursor: 'nwse-resize' },
  ];
  for (const { edge, cursor } of RESIZE_HANDLES) {
    const handle = document.createElement('div');
    handle.className = `resize-handle resize-handle-${edge}`;
    handle.dataset.resizeEdge = edge;
    handle.addEventListener('pointerdown', (event: PointerEvent) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      const pointerId = event.pointerId;
      const originX = event.clientX;
      const originY = event.clientY;
      const startGeom = geom.displayed;
      let moved = false;
      let pendingDx = 0;
      let pendingDy = 0;
      let resizeRafId: number | null = null;
      const applyPending = (): void => {
        if (pendingDx !== 0 || pendingDy !== 0) moved = true;
        const viewport = currentViewport();
        geom.resizeTo(resizeGeometry(startGeom, edge, pendingDx, pendingDy, viewport), viewport);
        paint();
      };
      try {
        handle.setPointerCapture(pointerId);
      } catch {
        // Ignore if pointer capture is rejected by the host document.
      }
      sheet.dataset.active = 'true';
      sheet.dataset.resizing = 'true';
      sheet.style.cursor = cursor;

      const onMove = (move: PointerEvent): void => {
        if (move.pointerId !== pointerId) return;
        pendingDx = move.clientX - originX;
        pendingDy = move.clientY - originY;
        if (pendingDx !== 0 || pendingDy !== 0) moved = true;
        if (resizeRafId !== null) return;
        resizeRafId = requestAnimationFrame(() => {
          resizeRafId = null;
          applyPending();
        });
      };

      const onDone = (end: PointerEvent): void => {
        if (end.pointerId !== pointerId) return;
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onDone);
        handle.removeEventListener('pointercancel', onDone);
        if (resizeRafId !== null) {
          cancelAnimationFrame(resizeRafId);
          resizeRafId = null;
        }
        pendingDx = end.clientX - originX;
        pendingDy = end.clientY - originY;
        if (moved || pendingDx !== 0 || pendingDy !== 0) {
          applyPending();
        }
        delete sheet.dataset.active;
        delete sheet.dataset.resizing;
        sheet.style.cursor = '';
        if (moved) geom.commit();
        tellFrame({ channel: FRAME_CHANNEL, type: 'geometry', geometry: geom.displayed });
      };

      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onDone);
      handle.addEventListener('pointercancel', onDone);
    });
    gripElements.push({ edge, el: handle });
    gripsContainer.append(handle);
  }

  geom.fit(currentViewport());
  paint();

  const syncOpenState = (): void => {
    if (!isRuntimeAlive()) return;
    chrome.runtime
      .sendMessage({ type: 'content-ready' } satisfies RuntimeMessage)
      .then((reply) => {
        const parsed = reply as ContentReadyReply | undefined;
        if (parsed?.ok && parsed.open && !isOpen()) {
          setOpen(true, false);
        }
      })
      .catch(() => {});
  };

  void Promise.all([
    chrome.storage.local
      .get([CONSENT_KEY, GEOMETRY_KEY, SETTINGS_KEY])
      .catch(() => ({} as Record<string, unknown>)),
    isRuntimeAlive()
      ? chrome.runtime
          .sendMessage({ type: 'content-ready' } satisfies RuntimeMessage)
          .catch(() => undefined)
      : Promise.resolve(undefined),
  ]).then(([stored, readyReply]) => {
    consented = hasValidConsent(stored[CONSENT_KEY]);
    consentHydrated = true;
    if (stored[GEOMETRY_KEY]) {
      const migrated = geom.hydrate(stored[GEOMETRY_KEY], currentViewport());
      paint();
      tellFrame({ channel: FRAME_CHANNEL, type: 'geometry', geometry: geom.displayed });
      if (migrated && isRuntimeAlive() && consented && geom.preferred) {
        void chrome.storage.local.set({ [GEOMETRY_KEY]: geom.preferred });
      }
    }
    if (stored[SETTINGS_KEY]) {
      const coerced = coerceSettings(stored[SETTINGS_KEY]);
      shortcuts = coerced.shortcuts;
      applyWindowTheme(coerced.theme, coerced.accent);
    }
    const parsed = readyReply as ContentReadyReply | undefined;
    if (parsed?.ok && parsed.open && !isOpen()) {
      setOpen(true, false);
    }
  });

  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    if (iframe) {
      iframe.remove();
      iframe = null;
      frameReady = false;
      registeredNonce = null;
      registerInFlight = null;
    }
    openState = false;
    delete frame.dataset.open;
    delete frame.dataset.mounted;
    delete gripsContainer.dataset.open;
    syncOpenState();
  });

  chrome.storage.onChanged?.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (CONSENT_KEY in changes) {
      consentHydrated = true;
      consented = hasValidConsent(changes[CONSENT_KEY]?.newValue);
    }
    if (SETTINGS_KEY in changes) {
      const raw = changes[SETTINGS_KEY]?.newValue;
      const coerced = raw ? coerceSettings(raw) : DEFAULT_SETTINGS;
      shortcuts = coerced.shortcuts;
      applyWindowTheme(coerced.theme, coerced.accent);
    }
  });

  // ------------------------------------------------------- show and hide

  let openState = false;
  let openRafId: number | null = null;
  let closeTimer: number | null = null;

  const setOpen = (open: boolean, report = true): void => {
    if (openRafId !== null) {
      cancelAnimationFrame(openRafId);
      openRafId = null;
    }
    if (closeTimer !== null) {
      window.clearTimeout(closeTimer);
      closeTimer = null;
    }
    openState = open;
    if (open) {
      ensureIframe();
      promoteHostToTopLayer();
      geom.fit(currentViewport());
      gripsContainer.dataset.open = 'true';
      paint();
      tellFrame({ channel: FRAME_CHANNEL, type: 'geometry', geometry: geom.displayed });
      const alreadyVisible = frame.dataset.mounted === 'true' && frame.dataset.open === 'true';
      frame.dataset.mounted = 'true';
      if (!alreadyVisible) {
        frame.dataset.open = 'false';
        void frame.offsetWidth;
        openRafId = requestAnimationFrame(() => {
          openRafId = null;
          if (openState) frame.dataset.open = 'true';
        });
      }
    } else {
      endGesture();
      frame.dataset.open = 'false';
      delete gripsContainer.dataset.open;
      const finalizeClose = (): void => {
        if (closeTimer !== null) {
          window.clearTimeout(closeTimer);
          closeTimer = null;
        }
        frame.removeEventListener('transitionend', onCloseTransitionEnd);
        if (!openState) {
          delete frame.dataset.mounted;
        }
      };
      const onCloseTransitionEnd = (event: TransitionEvent): void => {
        if (event.target === frame && (event.propertyName === 'opacity' || event.propertyName === 'transform')) {
          finalizeClose();
        }
      };
      frame.addEventListener('transitionend', onCloseTransitionEnd);
      closeTimer = window.setTimeout(finalizeClose, 150);
    }
    if (report) {
      chrome.runtime
        .sendMessage({ type: 'window-state', open } satisfies RuntimeMessage)
        .catch(() => {});
    }
  };

  const isOpen = (): boolean => openState;

  // ------------------------------------------------------- drag and resize

  let mode: GestureMode | null = null;
  let base: Geometry = geom.displayed;
  let startX = 0;
  let startY = 0;
  let gestureMoved = false;
  let pendingGestureDx = 0;
  let pendingGestureDy = 0;
  let gestureRafId: number | null = null;

  const applyGesture = (): void => {
    if (!mode) return;
    if (pendingGestureDx !== 0 || pendingGestureDy !== 0) gestureMoved = true;
    const viewport = currentViewport();
    if (mode === 'move') {
      geom.moveTo(base.x + pendingGestureDx, base.y + pendingGestureDy, viewport);
    } else {
      geom.resizeTo(
        resizeGeometry(base, 'se', pendingGestureDx, pendingGestureDy, viewport),
        viewport,
      );
    }
    paint();
  };

  const beginGesture = (next: GestureMode, x: number, y: number): void => {
    mode = next;
    base = geom.displayed;
    startX = base.x + x;
    startY = base.y + y;
    gestureMoved = false;
    pendingGestureDx = 0;
    pendingGestureDy = 0;
    if (gestureRafId !== null) {
      cancelAnimationFrame(gestureRafId);
      gestureRafId = null;
    }
    sheet.dataset.active = 'true';
    sheet.dataset.mode = next;
  };

  const moveGesture = (dx: number, dy: number): void => {
    if (!mode) return;
    pendingGestureDx = dx;
    pendingGestureDy = dy;
    if (dx !== 0 || dy !== 0) gestureMoved = true;
    if (gestureRafId !== null) return;
    gestureRafId = requestAnimationFrame(() => {
      gestureRafId = null;
      applyGesture();
    });
  };

  const endGesture = (): void => {
    if (!mode) return;
    if (gestureRafId !== null) {
      cancelAnimationFrame(gestureRafId);
      gestureRafId = null;
    }
    if (gestureMoved) applyGesture();
    mode = null;
    delete sheet.dataset.active;
    delete sheet.dataset.mode;
    if (gestureMoved) geom.commit();
    tellFrame({ channel: FRAME_CHANNEL, type: 'geometry', geometry: geom.displayed });
  };

  sheet.addEventListener('pointermove', (e: PointerEvent) => {
    if (!mode) return;
    if ((e.buttons & 1) === 0) {
      endGesture();
      return;
    }
    moveGesture(e.clientX - startX, e.clientY - startY);
  });
  sheet.addEventListener('pointerup', (e: PointerEvent) => {
    if (mode) moveGesture(e.clientX - startX, e.clientY - startY);
    endGesture();
  });
  sheet.addEventListener('pointercancel', () => {
    endGesture();
  });

  window.addEventListener('resize', () => {
    if (isOpen()) {
      geom.fit(currentViewport());
      paint();
      tellFrame({ channel: FRAME_CHANNEL, type: 'geometry', geometry: geom.displayed });
    }
  });

  // ---------------------------------------------- toggle-window shortcut

  const onPageKeyDown = (event: KeyboardEvent): void => {
    if (!event.isTrusted) return;
    if (!isRuntimeAlive()) {
      window.removeEventListener('keydown', onPageKeyDown, true);
      return;
    }
    if (event.repeat) return;
    if (!event.ctrlKey && !event.altKey && !event.metaKey) return;

    const binding = shortcuts.toggleWindow;
    if (binding && matchesShortcut(event, binding)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen(!isOpen(), true);
    }
  };

  window.addEventListener('keydown', onPageKeyDown, true);

  // --------------------------------------------------- messages from the ui

  window.addEventListener('message', (event: MessageEvent) => {
    if (!iframe || event.source !== iframe.contentWindow || !allowedFrameOrigins.has(event.origin)) {
      return;
    }
    activeFrameOrigin = event.origin;
    const message: unknown = event.data;
    if (!isFrameMessage(message)) return;

    switch (message.type) {
      case 'ready':
        frameReady = true;
        void (async () => {
          let nonceToSend = registeredNonce;
          if (!nonceToSend && registerInFlight) {
            nonceToSend = await registerInFlight;
          }
          if (!nonceToSend) {
            nonceToSend = await registerFreshNonce();
          }
          if (!nonceToSend) return;
          registeredNonce = null;
          tellFrame({
            channel: FRAME_CHANNEL,
            type: 'geometry',
            geometry: geom.displayed,
            mountNonce: nonceToSend,
          });
        })();
        break;
      case 'gesture-start':
        beginGesture(message.mode, message.x, message.y);
        break;
      case 'gesture-move':
        moveGesture(message.dx, message.dy);
        break;
      case 'gesture-end':
        endGesture();
        break;
      case 'toggle-full-height':
        geom.toggleFullHeight(currentViewport());
        paint();
        tellFrame({ channel: FRAME_CHANNEL, type: 'geometry', geometry: geom.displayed });
        break;
      case 'close':
        endGesture();
        setOpen(false, false);
        chrome.runtime.sendMessage({ type: 'close-window' } satisfies RuntimeMessage).catch(() => {});
        break;
      default:
        break;
    }
  });

  // ----------------------------------------------- messages from the worker

  const TOP_FRAME_CONSENTED_MESSAGES = new Set<string>(['read-page-context']);

  const handleTopFrameMessage = (
    message: RuntimeMessage,
    sendResponse: (response?: unknown) => void,
  ): boolean => {
    switch (message.type) {
      case 'show-window':
        setOpen(true, false);
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'hide-window':
        setOpen(false, false);
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'toggle-window':
        setOpen(!isOpen());
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'read-page-context': {
        try {
          const text = extractStructuredPageContext(HOST_ID, 14_000);
          sendResponse({
            ok: true,
            text,
            title: document.title || '',
            url: location.href,
          } satisfies PageContextReply);
        } catch (error) {
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : 'could not read page text.',
          } satisfies PageContextReply);
        }
        return false;
      }

      default:
        return false;
    }
  };

  chrome.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
    if (TOP_FRAME_CONSENTED_MESSAGES.has(message.type)) {
      if (!consentHydrated) {
        void ensureConsented().then((ok) => {
          if (!ok) {
            sendResponse({ ok: false, error: 'consent required.' } satisfies AckReply);
            return;
          }
          handleTopFrameMessage(message, sendResponse);
        });
        return true;
      }
      if (!consented) {
        sendResponse({ ok: false, error: 'consent required.' } satisfies AckReply);
        return false;
      }
    }
    return handleTopFrameMessage(message, sendResponse);
  });

  window.addEventListener('pagehide', () => {
    endGesture();
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
      if (isRuntimeAlive() && consented && geom.preferred) {
        void chrome.storage.local.set({ [GEOMETRY_KEY]: geom.preferred });
      }
    }
  });
}
