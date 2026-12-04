// the floating window, page-level custom shortcuts, and autofill overlay host.
//
// injected passively on http(s) pages so user-customized shortcuts (such as
// direct headless autofill and headless undo) work immediately without needing
// to open the window first. the react iframe itself is mounted lazily only the
// first time the user actually opens the floating window, keeping idle memory
// and startup cost near zero.

import {
  clampToViewport,
  coerceGeometry,
  coerceSettings,
  MIN_OPACITY,
  MIN_SIZE,
  SETTINGS_KEY,
  type Geometry,
} from '~/shared/settings';
import {
  FRAME_CHANNEL,
  isFrameMessage,
  type AckReply,
  type ActiveFieldReply,
  type GestureMode,
  type HostMessage,
  type RuntimeMessage,
  type SnapshotReply,
  type TriggeredShortcutAction,
} from '~/shared/protocol';
import { isSensitiveField } from '~/shared/autofill';
import {
  DEFAULT_SHORTCUTS,
  matchesShortcut,
  type ShortcutMap,
} from '~/shared/shortcuts';
import { executeAutofillActions, undoAutofill } from './autofill-exec';
import { createCircleSelect } from './circle-select';
import { createGuidanceLayer } from './guidance-layer';
import { createAutofillOverlay } from './overlay';
import { captureDomSnapshot, extractSafetyMeta } from './snapshot';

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
  setup();
}

function setup(): void {
  // initialize synchronously with defaults so chrome.runtime.onMessage and
  // keyboard shortcuts are live immediately before storage finishes hydrating.
  let geometry = coerceGeometry(undefined);
  let shortcuts: ShortcutMap = { ...DEFAULT_SHORTCUTS };

  // remove any orphaned host left behind by a previous extension reload.
  document.getElementById(HOST_ID)?.remove();

  const host = document.createElement('div');
  host.id = HOST_ID;
  // `all: initial` first, so a page with aggressive global css cannot restyle
  // the one element of ours it can actually see.
  host.style.cssText = 'all: initial;';
  const shadow = host.attachShadow({ mode: 'closed' });

  const frame = document.createElement('div');
  frame.className = 'window';

  const panelUrl = chrome.runtime.getURL('panel.html');
  const frameOrigin = new URL(panelUrl).origin;
  let iframe: HTMLIFrameElement | null = null;
  let frameReady = false;

  const ensureIframe = (): HTMLIFrameElement => {
    if (iframe) return iframe;
    const node = document.createElement('iframe');
    node.src = panelUrl;
    node.title = 'tabwhisker';
    node.allow = 'clipboard-write; microphone';
    frame.append(node);
    iframe = node;
    return node;
  };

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

  shadow.append(style, sheet, frame);
  const autofillOverlay = createAutofillOverlay(shadow);
  const guidanceLayer = createGuidanceLayer(shadow, HOST_ID);
  const circleSelect = createCircleSelect(shadow, HOST_ID);
  document.documentElement.append(host);

  // remember the last focused editable field on the host page so clicking a
  // refine button inside the floating iframe still knows which field to rewrite.
  let lastEditableRef: WeakRef<HTMLElement> | null = null;
  const isEditableHostField = (el: Element | null): el is HTMLElement => {
    if (!(el instanceof HTMLElement)) return false;
    if (el.id === HOST_ID || el.closest(`#${HOST_ID}`)) return false;
    if (el instanceof HTMLTextAreaElement) return !el.disabled && !el.readOnly;
    if (el instanceof HTMLInputElement) {
      const blocked = ['password', 'file', 'hidden', 'submit', 'button', 'checkbox', 'radio', 'image', 'reset'];
      return !el.disabled && !el.readOnly && !blocked.includes(el.type.toLowerCase());
    }
    return el.isContentEditable || el.getAttribute('role') === 'textbox';
  };
  document.addEventListener(
    'focusin',
    (event) => {
      const target = event.target instanceof Element ? event.target : document.activeElement;
      if (isEditableHostField(target) && !isSensitiveField(extractSafetyMeta(target))) {
        lastEditableRef = new WeakRef(target);
      }
    },
    { capture: true, passive: true },
  );

  const resolveActiveEditableField = (): HTMLElement | null => {
    const active = document.activeElement;
    if (isEditableHostField(active) && !isSensitiveField(extractSafetyMeta(active))) return active;
    const remembered = lastEditableRef?.deref() ?? null;
    if (remembered && remembered.isConnected && isEditableHostField(remembered) && !isSensitiveField(extractSafetyMeta(remembered))) {
      return remembered;
    }
    return null;
  };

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

  const isRuntimeAlive = (): boolean => Boolean(chrome?.runtime?.id);

  const save = (): void => {
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      if (!isRuntimeAlive()) return;
      void chrome.storage.local.set({ [GEOMETRY_KEY]: geometry });
    }, SAVE_DELAY_MS);
  };

  const apply = (next: Geometry, persist = true): void => {
    geometry = fitHere(next);
    paint();
    if (persist) save();
  };

  const tellFrame = (message: HostMessage): void => {
    if (!frameReady || !iframe) return;
    iframe.contentWindow?.postMessage(message, frameOrigin);
  };

  apply(geometry, false);

  // hydrate persisted geometry & custom shortcuts asynchronously once ready.
  void chrome.storage.local.get([GEOMETRY_KEY, SETTINGS_KEY]).then((stored) => {
    if (stored[GEOMETRY_KEY]) {
      apply(coerceGeometry(stored[GEOMETRY_KEY]), false);
      tellFrame({ channel: FRAME_CHANNEL, type: 'geometry', geometry });
    }
    if (stored[SETTINGS_KEY]) {
      shortcuts = coerceSettings(stored[SETTINGS_KEY]).shortcuts;
    }
  });

  chrome.storage.onChanged?.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (changes[SETTINGS_KEY]?.newValue) {
      shortcuts = coerceSettings(changes[SETTINGS_KEY].newValue).shortcuts;
    }
  });

  // ------------------------------------------------------- show and hide

  const setOpen = (open: boolean, report = true): void => {
    if (open) ensureIframe();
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

  // ---------------------------------------------- user-editable page shortcuts

  const PAGE_ACTIONS: readonly TriggeredShortcutAction[] = [
    'autofill',
    'circleSelect',
    'toggleWindow',
    'solve',
    'capture',
    'reset',
    'undoAutofill',
  ];

  const onPageKeyDown = (event: KeyboardEvent): void => {
    if (!isRuntimeAlive()) {
      window.removeEventListener('keydown', onPageKeyDown, true);
      return;
    }
    if (event.repeat) return;
    // require at least one modifier for global page triggers so normal typing is never intercepted.
    if (!event.ctrlKey && !event.altKey && !event.metaKey) return;

    for (const action of PAGE_ACTIONS) {
      const binding = shortcuts[action];
      if (!binding) continue;
      if (matchesShortcut(event, binding)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        chrome.runtime
          .sendMessage({ type: 'shortcut-triggered', action } satisfies RuntimeMessage)
          .catch(() => {});
        return;
      }
    }
  };

  window.addEventListener('keydown', onPageKeyDown, true);

  // --------------------------------------------------- messages from the ui

  window.addEventListener('message', (event: MessageEvent) => {
    if (!iframe || event.source !== iframe.contentWindow || event.origin !== frameOrigin) return;
    const message: unknown = event.data;
    if (!isFrameMessage(message)) return;

    switch (message.type) {
      case 'ready':
        frameReady = true;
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
        autofillOverlay.clear();
        guidanceLayer.clear();
        circleSelect.cancel(false);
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
        autofillOverlay.clear();
        guidanceLayer.clear();
        circleSelect.cancel(false);
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'toggle-window':
        setOpen(!isOpen());
        if (!isOpen()) {
          autofillOverlay.clear();
          guidanceLayer.clear();
          circleSelect.cancel(false);
        }
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'conceal-for-capture':
        frame.dataset.concealed = 'true';
        autofillOverlay.setConcealed(true);
        guidanceLayer.setConcealed(true);
        requestAnimationFrame(() => {
          requestAnimationFrame(() => sendResponse({ ok: true } satisfies AckReply));
        });
        return true;

      case 'reveal-after-capture':
        delete frame.dataset.concealed;
        autofillOverlay.setConcealed(false);
        guidanceLayer.setConcealed(false);
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'snapshot-page': {
        try {
          const snapshot = captureDomSnapshot(HOST_ID);
          sendResponse({ ok: true, snapshot } satisfies SnapshotReply);
        } catch (error) {
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : 'could not inspect page fields.',
          } satisfies SnapshotReply);
        }
        return false;
      }

      case 'set-suggestions':
        autofillOverlay.setSuggestions(message.plan, message.style, {
          focusFirst: message.focusFirst === true,
        });
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'update-suggestion-style':
        autofillOverlay.updateStyle(message.style);
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'clear-suggestions':
        autofillOverlay.clear();
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'autofill-status':
        autofillOverlay.showStatus(
          message.text,
          message.tone,
          message.overlayOpacity,
          message.accent,
        );
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'apply-autofill': {
        void (async () => {
          autofillOverlay.clear();
          const result = await executeAutofillActions(message.plan, {
            useCdpFallback: message.useCdpFallback === true,
          });
          const appliedIndices = result.outcomes
            .filter((o) => o.status === 'applied' || o.status === 'applied-cdp')
            .map((o) => o.index);
          if (appliedIndices.length > 0) {
            autofillOverlay.flashApplied(message.plan.snapshotId, appliedIndices);
          }
          sendResponse(result);
        })();
        return true;
      }

      case 'undo-autofill':
        autofillOverlay.clear();
        sendResponse(undoAutofill(message.applyId));
        return false;

      case 'set-guidance':
        guidanceLayer.setMarks(message.marks, message.accent);
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'clear-guidance':
        guidanceLayer.clear();
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'start-circle-select':
        circleSelect.start(message.accent || '#dd2f7f');
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'cancel-circle-select':
        circleSelect.cancel(false);
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'read-active-field': {
        const el = resolveActiveEditableField();
        if (!el) {
          sendResponse({
            ok: false,
            error: 'click inside a text field on the page first.',
          } satisfies ActiveFieldReply);
          return false;
        }
        const text =
          el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
            ? el.value
            : (el.innerText || el.textContent || '');
        const label =
          el.getAttribute('aria-label') ||
          (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.placeholder : '') ||
          el.getAttribute('name') ||
          'field';
        sendResponse({ ok: true, text, label } satisfies ActiveFieldReply);
        return false;
      }

      case 'replace-active-field': {
        const el = resolveActiveEditableField();
        if (!el) {
          sendResponse({ ok: false, error: 'active text field is no longer available.' } satisfies AckReply);
          return false;
        }
        if (isSensitiveField(extractSafetyMeta(el))) {
          sendResponse({ ok: false, error: 'refused to modify a sensitive field.' } satisfies AckReply);
          return false;
        }
        try {
          el.focus({ preventScroll: true });
          if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
            const proto =
              el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) setter.call(el, message.value);
            else el.value = message.value;
            el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
            el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
          } else {
            const doc = el.ownerDocument;
            const sel = doc.getSelection();
            if (sel) {
              const range = doc.createRange();
              range.selectNodeContents(el);
              sel.removeAllRanges();
              sel.addRange(range);
            }
            if (!doc.execCommand('insertText', false, message.value)) {
              el.textContent = message.value;
              el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
            }
            el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
          }
          sendResponse({ ok: true } satisfies AckReply);
        } catch (err) {
          sendResponse({
            ok: false,
            error: err instanceof Error ? err.message : 'could not update field.',
          } satisfies AckReply);
        }
        return false;
      }

      default:
        return false;
    }
  });

  // a page that unloads takes the window with it; make sure the last position
  // is not lost in the process.
  window.addEventListener('pagehide', () => {
    autofillOverlay.clear();
    guidanceLayer.clear();
    circleSelect.cancel(false);
    if (saveTimer !== undefined) clearTimeout(saveTimer);
    if (!isRuntimeAlive()) return;
    void chrome.storage.local.set({ [GEOMETRY_KEY]: geometry });
  });
}
