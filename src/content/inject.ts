// the floating window itself.
//
// the page gets a single host element with a closed shadow root, and inside it
// an iframe pointing at the extension's own ui page. that boundary is the point:
// the page can reach neither the api key nor the conversation, and the page's
// own css cannot reach in and wreck the window.
//
// the ui draws the title bar and the resize corner, but it cannot move itself —
// a pointer that leaves the iframe stops sending it events. so the ui says "the
// user started dragging" and this script takes over, tracking the pointer over
// a transparent sheet laid across the page.

import {
  clampToViewport,
  coerceGeometry,
  MIN_OPACITY,
  MIN_SIZE,
  type Geometry,
} from '~/shared/settings';
import {
  FRAME_CHANNEL,
  isFrameMessage,
  type AckReply,
  type GestureMode,
  type HostMessage,
  type RuntimeMessage,
} from '~/shared/protocol';

const HOST_ID = 'tabwhisker-host';
const GEOMETRY_KEY = 'geometry';
const SAVE_DELAY_MS = 400;

declare global {
  interface Window {
    __tabwhiskerInjected?: boolean;
  }
}

// the worker re-runs this file on every navigation and tab switch, which is the
// cheapest way to be sure it is there. running twice must be harmless.
if (window.__tabwhiskerInjected) {
  // already set up; nothing to do.
} else {
  window.__tabwhiskerInjected = true;
  void setup();
}

async function setup(): Promise<void> {
  const stored = await chrome.storage.local.get(GEOMETRY_KEY);
  let geometry = coerceGeometry(stored[GEOMETRY_KEY]);

  const host = document.createElement('div');
  host.id = HOST_ID;
  // `all: initial` first, so a page with aggressive global css cannot restyle
  // the one element of ours it can actually see.
  host.style.cssText = 'all: initial;';
  const shadow = host.attachShadow({ mode: 'closed' });

  const frame = document.createElement('div');
  frame.className = 'window';
  const iframe = document.createElement('iframe');
  iframe.src = chrome.runtime.getURL('panel.html');
  iframe.title = 'tabwhisker';
  iframe.allow = 'clipboard-write';
  const frameOrigin = new URL(iframe.src).origin;

  const sheet = document.createElement('div');
  sheet.className = 'sheet';

  const style = document.createElement('style');
  style.textContent = `
    :host { all: initial; }
    .window {
      position: fixed;
      z-index: 2147483647;
      border-radius: 14px;
      border: 1.5px solid rgba(2, 69, 82, 0.72);
      overflow: hidden;
      box-shadow: 0 22px 54px rgba(0, 0, 0, 0.58), 0 0 0 1px rgba(0, 0, 0, 0.65);
      background: #111115;
      display: none;
      contain: layout paint;
    }
    .window[data-open='true'] { display: block; }
    .window[data-concealed='true'] { visibility: hidden; }
    iframe {
      display: block;
      width: 100%;
      height: 100%;
      border: 0;
      color-scheme: dark;
    }
    /* laid over the page while dragging, so the pointer keeps reaching us even
       once it has left the window. */
    .sheet {
      position: fixed;
      inset: 0;
      z-index: 2147483646;
      display: none;
      cursor: grabbing;
    }
    .sheet[data-active='true'] { display: block; }
    .sheet[data-mode='resize'] { cursor: nwse-resize; }
  `;

  frame.append(iframe);
  shadow.append(style, sheet, frame);
  document.documentElement.append(host);

  // ------------------------------------------------------------- geometry

  let saveTimer: number | undefined;

  const fitHere = (value: Geometry): Geometry =>
    clampToViewport(value, { width: window.innerWidth, height: window.innerHeight });

  const paint = (): void => {
    frame.style.left = `${geometry.x}px`;
    frame.style.top = `${geometry.y}px`;
    frame.style.width = `${geometry.width}px`;
    frame.style.height = `${geometry.height}px`;
    frame.style.opacity = String(geometry.opacity);
  };

  const save = (): void => {
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      void chrome.storage.local.set({ [GEOMETRY_KEY]: geometry });
    }, SAVE_DELAY_MS);
  };

  const apply = (next: Geometry, persist = true): void => {
    geometry = fitHere(next);
    paint();
    if (persist) save();
  };

  const tellFrame = (message: HostMessage): void => {
    iframe.contentWindow?.postMessage(message, frameOrigin);
  };

  apply(geometry, false);

  // ------------------------------------------------------- show and hide

  const setOpen = (open: boolean, report = true): void => {
    frame.dataset.open = String(open);
    if (open) {
      apply(geometry, false);
      tellFrame({ channel: FRAME_CHANNEL, type: 'geometry', geometry });
    }
    if (report) {
      // the worker owns this flag; we only tell it what happened here.
      chrome.runtime
        .sendMessage({ type: 'window-state', open } satisfies RuntimeMessage)
        .catch(() => {});
    }
  };

  const isOpen = (): boolean => frame.dataset.open === 'true';

  // ------------------------------------------------------- drag and resize
  //
  // the ui runs the gesture and sends us offsets. it has to: pressing the
  // mouse inside an iframe gives that iframe an implicit pointer capture for
  // the whole drag, so this script never sees the moves and could not follow
  // the pointer if it wanted to. the sheet below still goes up, to keep the
  // page underneath from reacting to a drag passing over it.

  let mode: GestureMode | null = null;
  let base: Geometry = geometry;

  const beginGesture = (next: GestureMode): void => {
    mode = next;
    base = geometry;
    sheet.dataset.active = 'true';
    sheet.dataset.mode = next;
  };

  const moveGesture = (dx: number, dy: number): void => {
    if (!mode) return;
    if (mode === 'move') {
      apply({ ...base, x: base.x + dx, y: base.y + dy }, false);
    } else {
      apply(
        {
          ...base,
          width: Math.max(MIN_SIZE.width, base.width + dx),
          height: Math.max(MIN_SIZE.height, base.height + dy),
        },
        false,
      );
    }
  };

  const endGesture = (): void => {
    if (!mode) return;
    mode = null;
    delete sheet.dataset.active;
    delete sheet.dataset.mode;
    save();
    tellFrame({ channel: FRAME_CHANNEL, type: 'geometry', geometry });
  };

  window.addEventListener('resize', () => {
    if (isOpen()) apply(geometry);
  });

  // --------------------------------------------------- messages from the ui

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== iframe.contentWindow || event.origin !== frameOrigin) return;
    const message: unknown = event.data;
    if (!isFrameMessage(message)) return;

    switch (message.type) {
      case 'ready':
        tellFrame({ channel: FRAME_CHANNEL, type: 'geometry', geometry });
        break;
      case 'gesture-start':
        beginGesture(message.mode);
        break;
      case 'gesture-move':
        moveGesture(message.dx, message.dy);
        break;
      case 'gesture-end':
        endGesture();
        break;
      case 'set-opacity':
        apply({ ...geometry, opacity: Math.max(MIN_OPACITY, Math.min(1, message.opacity)) });
        break;
      case 'close':
        setOpen(false, false);
        chrome.runtime.sendMessage({ type: 'close-window' } satisfies RuntimeMessage).catch(() => {});
        break;
      default:
        break;
    }
  });

  // ----------------------------------------------- messages from the worker

  chrome.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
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

      case 'conceal-for-capture':
        frame.dataset.concealed = 'true';
        // answer only once the page has actually painted without us, or the
        // screenshot catches the window on its way out.
        requestAnimationFrame(() => {
          requestAnimationFrame(() => sendResponse({ ok: true } satisfies AckReply));
        });
        return true;

      case 'reveal-after-capture':
        delete frame.dataset.concealed;
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      default:
        return false;
    }
  });

  // a page that unloads takes the window with it; make sure the last position
  // is not lost in the process.
  window.addEventListener('pagehide', () => {
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    void chrome.storage.local.set({ [GEOMETRY_KEY]: geometry });
  });
}
