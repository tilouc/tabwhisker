// the floating window, page-level custom shortcuts, and autofill overlay host.
//
// injected passively on http(s) pages so user-customized shortcuts (such as
// direct headless autofill and headless undo) work immediately without needing
// to open the window first. the react iframe itself is mounted lazily only the
// first time the user actually opens the floating window, keeping idle memory
// and startup cost near zero.

import { DEFAULT_ACCENT, windowPalette } from '~/shared/accent';
import { CONSENT_KEY, hasValidConsent } from '~/shared/consent';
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
  FRAME_CHANNEL,
  isFrameMessage,
  type AckReply,
  type ActiveFieldReply,
  type CardFieldCheckReply,
  type CatActionCheckReply,
  type ContentReadyReply,
  type FieldCountReply,
  type GestureMode,
  type HostMessage,
  type PageContextReply,
  type RuntimeMessage,
  type SnapshotReply,
  type SuggestionStyle,
  type TriggeredShortcutAction,
} from '~/shared/protocol';
import { isSensitiveField } from '~/shared/autofill';
import {
  detectPersonScope,
  loadMemory,
  questionKeyForLabel,
  slotCategoryForKey,
  topLevelDomain,
  type FilledValueRecord,
} from '~/shared/memory';
import { evaluatePageSafety } from '~/shared/site-guard';
import {
  DEFAULT_SHORTCUTS,
  matchesShortcut,
  type ShortcutMap,
} from '~/shared/shortcuts';
import { executeAutofillActions, undoAutofill } from './autofill-exec';
import { attachLazyCatController } from './cat-controller';
import { createCircleSelect } from './circle-select';
import { scanLocalPageFields } from './field-count';
import { createGuidanceLayer } from './guidance-layer';
import { createAutofillOverlay, type AutofillOverlayController } from './overlay';
import { createProactiveWatcher } from './proactive';
import { createRememberBubble } from './remember-bubble';
import {
  captureDomSnapshot,
  extractSafetyMeta,
  extractStructuredPageContext,
  hasCardFieldInDocument,
  resolveSnapshotElement,
} from './snapshot';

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

const PAGE_ACTIONS: readonly TriggeredShortcutAction[] = [
  'catAction',
  'circleSelect',
  'toggleWindow',
  'capture',
  'undoAutofill',
];

function createMountNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function isEditableHostField(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el.id === HOST_ID || el.closest(`#${HOST_ID}`)) return false;
  if (el instanceof HTMLTextAreaElement) return !el.disabled && !el.readOnly;
  if (el instanceof HTMLInputElement) {
    const blocked = ['password', 'file', 'hidden', 'submit', 'button', 'checkbox', 'radio', 'image', 'reset'];
    return !el.disabled && !el.readOnly && !blocked.includes(el.type.toLowerCase());
  }
  return el.isContentEditable || el.getAttribute('role') === 'textbox';
}

function createActiveFieldTracker(isConsented: () => boolean): {
  read(): ActiveFieldReply;
  replace(value: string): AckReply;
} {
  // remember the last focused editable field in this frame so clicking a
  // refine button inside the floating iframe still knows which field to rewrite.
  let lastEditableRef: WeakRef<HTMLElement> | null = null;
  document.addEventListener(
    'focusin',
    (event) => {
      if (!isConsented()) return;
      const target = event.target instanceof Element ? event.target : document.activeElement;
      if (isEditableHostField(target)) {
        if (isSensitiveField(extractSafetyMeta(target))) {
          lastEditableRef = null;
        } else {
          lastEditableRef = new WeakRef(target);
        }
      }
    },
    { capture: true, passive: true },
  );

  const resolve = (): HTMLElement | null => {
    if (!isConsented()) return null;
    const active = document.activeElement;
    if (isEditableHostField(active)) {
      if (isSensitiveField(extractSafetyMeta(active))) return null;
      return active;
    }
    const remembered = lastEditableRef?.deref() ?? null;
    if (
      remembered &&
      remembered.isConnected &&
      isEditableHostField(remembered) &&
      !isSensitiveField(extractSafetyMeta(remembered))
    ) {
      return remembered;
    }
    return null;
  };

  return {
    read(): ActiveFieldReply {
      if (!isConsented()) return { ok: false, error: 'consent required.' };
      const el = resolve();
      if (!el) {
        return { ok: false, error: 'click inside a text field on the page first.' };
      }
      const text =
        el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
          ? el.value
          : el.innerText || el.textContent || '';
      const label =
        el.getAttribute('aria-label') ||
        (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.placeholder : '') ||
        el.getAttribute('name') ||
        'field';
      return { ok: true, text, label };
    },
    replace(value: string): AckReply {
      if (!isConsented()) return { ok: false, error: 'consent required.' };
      const el = resolve();
      if (!el) {
        return { ok: false, error: 'active text field is no longer available.' };
      }
      if (isSensitiveField(extractSafetyMeta(el))) {
        return { ok: false, error: 'refused to modify a sensitive field.' };
      }
      try {
        el.focus({ preventScroll: true });
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
          const proto =
            el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) setter.call(el, value);
          else el.value = value;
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
          if (!doc.execCommand('insertText', false, value)) {
            el.textContent = value;
            el.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
          }
          el.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        }
        return { ok: true };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'could not update field.',
        };
      }
    },
  };
}

/**
 * lightweight subframe bridge: mounts zero DOM until suggestions actually target
 * this frame, while enabling cross-origin iframe snapshotting, autofill clicks,
 * overlay highlights, and custom shortcuts when focus is inside the iframe.
 */
function setupSubframe(): void {
  let consented = false;
  let consentHydrated = false;
  let shortcuts: ShortcutMap = { ...DEFAULT_SHORTCUTS };
  let frameTheme: ThemeMode = 'dark';
  let frameAccent = DEFAULT_ACCENT;
  let overlay: AutofillOverlayController | null = null;
  const activeField = createActiveFieldTracker(() => consented);
  const isRuntimeAlive = (): boolean => Boolean(chrome?.runtime?.id);

  const ensureSubframeConsented = async (): Promise<boolean> => {
    if (consentHydrated) return consented;
    const stored = await chrome.storage.local
      .get(CONSENT_KEY)
      .catch(() => ({} as Record<string, unknown>));
    consented = hasValidConsent(stored[CONSENT_KEY]);
    consentHydrated = true;
    return consented;
  };

  let subframeHost: HTMLDivElement | null = null;
  let promoteSubframeHost: (() => void) | null = null;
  const ensureOverlay = (): AutofillOverlayController => {
    if (overlay) {
      promoteSubframeHost?.();
      return overlay;
    }
    const host = document.createElement('div');
    host.id = HOST_ID;
    subframeHost = host;
    const shadow = host.attachShadow({ mode: 'closed' });
    const resetStyle = document.createElement('style');
    resetStyle.textContent = ':host { all: initial; pointer-events: none; }';
    shadow.append(resetStyle);
    overlay = createAutofillOverlay(shadow);
    overlay.setTheme(frameTheme, frameAccent);
    overlay.setAutoFilledHook((el, val) => catController.recordAutoFilled(el, val));
    promoteSubframeHost = mountPopoverHost(host);
    return overlay;
  };

  const catController = attachLazyCatController({
    isTopFrame: false,
    hostId: HOST_ID,
    getHostEl: () => subframeHost,
    getOverlay: ensureOverlay,
    hasOverlay: () => overlay !== null,
  });

  void chrome.storage.local.get([CONSENT_KEY, SETTINGS_KEY]).then((stored) => {
    consented = hasValidConsent(stored[CONSENT_KEY]);
    consentHydrated = true;
    if (stored[SETTINGS_KEY]) {
      const coerced = coerceSettings(stored[SETTINGS_KEY]);
      shortcuts = coerced.shortcuts;
      frameTheme = coerced.theme;
      frameAccent = coerced.accent;
      overlay?.setTheme(frameTheme, frameAccent);
    }
  });

  chrome.storage.onChanged?.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    if (CONSENT_KEY in changes) {
      consentHydrated = true;
      consented = hasValidConsent(changes[CONSENT_KEY]?.newValue);
      if (!consented) {
        overlay?.clear();
        overlay?.hideStatus();
        overlay?.clearLocalFilledMemoryValues();
      }
    }
    if (SETTINGS_KEY in changes) {
      const raw = changes[SETTINGS_KEY]?.newValue;
      const coerced = raw ? coerceSettings(raw) : DEFAULT_SETTINGS;
      shortcuts = coerced.shortcuts;
      frameTheme = coerced.theme;
      frameAccent = coerced.accent;
      overlay?.setTheme(frameTheme, frameAccent);
      overlay?.setLanguage(coerced.uiLanguage);
    }
  });

  const onPageKeyDown = (event: KeyboardEvent): void => {
    if (!event.isTrusted) return;
    if (!isRuntimeAlive()) {
      window.removeEventListener('keydown', onPageKeyDown, true);
      return;
    }
    if (event.repeat) return;
    if (!event.ctrlKey && !event.altKey && !event.metaKey) return;

    const editBinding = shortcuts.editSuggestion;
    if (editBinding && matchesShortcut(event, editBinding) && overlay?.editFocusedSuggestion()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }

    for (const action of PAGE_ACTIONS) {
      const binding = shortcuts[action];
      if (!binding) continue;
      if (matchesShortcut(event, binding)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        chrome.runtime
          .sendMessage({ type: 'shortcut-triggered', action } satisfies RuntimeMessage)
          .catch(() => { });
        return;
      }
    }
  };
  window.addEventListener('keydown', onPageKeyDown, true);

  const handleSubframeMessage = (
    message: RuntimeMessage,
    sendResponse: (response?: unknown) => void,
  ): boolean => {
    switch (message.type) {
      case 'snapshot-page': {
        try {
          const snapshot = captureDomSnapshot(subframeHost ?? HOST_ID, message.scope ?? 'viewport');
          const recentMemoryFills = overlay?.getLocalFilledMemoryValues() ?? [];
          sendResponse({
            ok: true,
            snapshot,
            ...(recentMemoryFills.length > 0 ? { recentMemoryFills } : {}),
          } satisfies SnapshotReply);
        } catch (error) {
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : 'could not inspect frame fields.',
          } satisfies SnapshotReply);
        }
        return false;
      }

      case 'get-local-filled-values':
        sendResponse({
          ok: true,
          memory: overlay?.getLocalFilledMemoryValues() ?? [],
          ai: [],
        });
        return false;

      case 'conceal-for-capture':
        overlay?.setConcealed(true);
        requestAnimationFrame(() => sendResponse({ ok: true } satisfies AckReply));
        return true;

      case 'reveal-after-capture':
        overlay?.setConcealed(false);
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'set-suggestions':
        ensureOverlay().setSuggestions(
          message.plan,
          {
            ...message.style,
            catActionShortcut: message.style.catActionShortcut ?? shortcuts.catAction,
            editSuggestionShortcut: message.style.editSuggestionShortcut ?? shortcuts.editSuggestion,
          },
          {
            focusFirst: message.focusFirst === true,
            ...(message.source ? { source: message.source } : {}),
          },
        );
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'confirm-all-suggestions':
        void (async () => {
          if (overlay?.hasActiveSuggestions()) {
            const res = await overlay.confirmAll(message.fromKey === true);
            sendResponse({ ok: true, ...res } satisfies CatActionCheckReply);
            return;
          }
          sendResponse({ ok: true, handled: false } satisfies CatActionCheckReply);
        })();
        return true;

      case 'edit-suggestion':
        sendResponse({ ok: Boolean(overlay?.editFocusedSuggestion()) } satisfies AckReply);
        return false;

      case 'check-card-field':
        sendResponse({
          ok: true,
          hasCard: hasCardFieldInDocument(subframeHost, HOST_ID),
        } satisfies CardFieldCheckReply);
        return false;

      case 'update-suggestion-style':
        overlay?.updateStyle({
          ...message.style,
          catActionShortcut: message.style.catActionShortcut ?? shortcuts.catAction,
          editSuggestionShortcut: message.style.editSuggestionShortcut ?? shortcuts.editSuggestion,
        });
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'clear-suggestions':
        overlay?.clear();
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'accept-suggestions':
        void (async () => {
          if (overlay?.hasActiveSuggestions()) {
            await overlay.acceptCurrent();
          }
          sendResponse({ ok: true } satisfies AckReply);
        })();
        return true;

      case 'dismiss-suggestions':
        overlay?.dismissCurrent();
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'apply-autofill': {
        void (async () => {
          overlay?.clear();
          const result = await executeAutofillActions(message.plan, {
            hostEl: subframeHost,
          });
          const appliedIndices = result.outcomes
            .filter((o) => o.status === 'applied')
            .map((o) => o.index);
          const appliedSet = new Set(appliedIndices);
          const memoryRecs: FilledValueRecord[] = [];
          for (const action of message.plan.actions) {
            if (action.op !== 'fill' || !appliedSet.has(action.index)) continue;
            const val = (action.value ?? '').trim();
            if (!val) continue;
            const resolved = resolveSnapshotElement(message.plan.snapshotId, action.index);
            if (resolved) catController.recordAutoFilled(resolved.element, val);
            if (message.source === 'memory') {
              const scope = detectPersonScope(action.label);
              const qKey = questionKeyForLabel(action.label ?? '', scope) ?? `${scope}:other`;
              memoryRecs.push({ value: val, category: slotCategoryForKey(qKey, val) });
            }
          }
          if (memoryRecs.length > 0) {
            ensureOverlay().recordLocalFilledMemoryValues(memoryRecs);
          }
          if (appliedIndices.length > 0 && overlay) {
            overlay.flashApplied(message.plan.snapshotId, appliedIndices);
          }
          sendResponse(result);
        })();
        return true;
      }

      case 'undo-autofill':
        overlay?.clear();
        sendResponse(undoAutofill(message.applyId));
        return false;

      case 'read-active-field':
        sendResponse(activeField.read());
        return false;

      case 'replace-active-field':
        sendResponse(activeField.replace(message.value));
        return false;

      default:
        return false;
    }
  };

  chrome.runtime.onMessage.addListener((message: RuntimeMessage, _sender, sendResponse) => {
    if (
      message.type === 'snapshot-page' ||
      message.type === 'set-suggestions' ||
      message.type === 'accept-suggestions' ||
      message.type === 'apply-autofill' ||
      message.type === 'undo-autofill' ||
      message.type === 'read-active-field' ||
      message.type === 'replace-active-field'
    ) {
      if (!consentHydrated) {
        void ensureSubframeConsented().then((ok) => {
          if (!ok) {
            sendResponse({ ok: false, error: 'consent required.' } satisfies AckReply);
            return;
          }
          handleSubframeMessage(message, sendResponse);
        });
        return true;
      }
      if (!consented) {
        sendResponse({ ok: false, error: 'consent required.' } satisfies AckReply);
        return false;
      }
    }
    return handleSubframeMessage(message, sendResponse);
  });

  window.addEventListener('pagehide', () => {
    catController.dispose();
    overlay?.clearLocalFilledMemoryValues();
    overlay?.clear();
  });

  // opaque-origin / srcdoc sandboxed iframes (e.g. Gemini Canvas / artifacts)
  // are injected via manifest match_origin_as_fallback even when executeScript
  // skips them — register their frameId lazily when interactive controls exist.
  const isOpaqueOrSrcdoc =
    location.origin === 'null' ||
    location.href === 'about:srcdoc' ||
    location.protocol === 'blob:';
  if (isOpaqueOrSrcdoc) {
    const announceIfInteractive = (): void => {
      if (!isRuntimeAlive() || !consented) return;
      if (document.querySelector('input, textarea, select, button, [role="button"], [contenteditable]')) {
        chrome.runtime.sendMessage({ type: 'frame-alive' } satisfies RuntimeMessage).catch(() => { });
      }
    };
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', announceIfInteractive, { once: true });
    } else {
      announceIfInteractive();
    }
    window.setTimeout(announceIfInteractive, 600);
  }
}

function mountPopoverHost(host: HTMLDivElement): () => void {
  // use native Popover API (`popover="manual"`) when available so tabwhisker's
  // floating window, suggestion borders, and toasts paint in Chrome's top-layer
  // above native `<dialog>.showModal()` modals (which beat even z-index max).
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
  // initialize synchronously with defaults so chrome.runtime.onMessage and
  // keyboard shortcuts are live immediately before storage finishes hydrating.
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
    .window[data-concealed='true'] {
      visibility: hidden !important;
      transition: none !important;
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
    .grips[data-concealed='true'] { display: none; }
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
  const autofillOverlay = createAutofillOverlay(shadow);
  const rememberBubble = createRememberBubble(shadow);
  const guidanceLayer = createGuidanceLayer(shadow, HOST_ID);
  const catController = attachLazyCatController({
    isTopFrame: true,
    hostId: HOST_ID,
    getHostEl: () => host,
    getOverlay: () => autofillOverlay,
    hasOverlay: () => true,
  });
  autofillOverlay.setAutoFilledHook((el, val) => catController.recordAutoFilled(el, val));
  let currentSettings = { ...DEFAULT_SETTINGS };
  const windowRectFromGeom = (): DOMRect | null => {
    if (!isOpen()) return null;
    const shown = geom.displayed;
    return {
      x: shown.x,
      y: shown.y,
      left: shown.x,
      top: shown.y,
      width: shown.width,
      height: shown.height,
      right: shown.x + shown.width,
      bottom: shown.y + shown.height,
      toJSON: () => ({
        x: shown.x,
        y: shown.y,
        left: shown.x,
        top: shown.y,
        width: shown.width,
        height: shown.height,
        right: shown.x + shown.width,
        bottom: shown.y + shown.height,
      }),
    };
  };
  const proactiveWatcher = createProactiveWatcher({
    getHostEl: () => host,
    getWindowRect: windowRectFromGeom,
    getOverlay: () => autofillOverlay,
    onTriggerArmy: () => {
      chrome.runtime
        .sendMessage({ type: 'shortcut-triggered', action: 'catAction' } satisfies RuntimeMessage)
        .catch(() => {});
    },
  });
  const syncProactive = (): void => {
    proactiveWatcher.configure({
      consented,
      autofillMode: currentSettings.autofillMode,
      catProactive: currentSettings.catProactive,
      blockedDomains: currentSettings.blockedDomains,
      lang: currentSettings.uiLanguage,
      catActionShortcut: shortcuts.catAction,
    });
  };
  let cropRevealTimer: number | undefined;
  const clearCropRevealTimer = (): void => {
    if (cropRevealTimer !== undefined) {
      clearTimeout(cropRevealTimer);
      cropRevealTimer = undefined;
    }
  };
  const setLayersConcealed = (concealed: boolean): void => {
    if (concealed) {
      frame.dataset.concealed = 'true';
      gripsContainer.dataset.concealed = 'true';
    } else {
      delete frame.dataset.concealed;
      delete gripsContainer.dataset.concealed;
    }
    autofillOverlay.setConcealed(concealed);
    guidanceLayer.setConcealed(concealed);
  };
  const circleSelect = createCircleSelect(shadow, HOST_ID, {
    onStart: () => {
      clearCropRevealTimer();
      setLayersConcealed(true);
    },
    onEnd: (selected) => {
      clearCropRevealTimer();
      if (!selected) {
        setLayersConcealed(false);
        return;
      }
      cropRevealTimer = window.setTimeout(() => {
        cropRevealTimer = undefined;
        setLayersConcealed(false);
      }, 1500);
    },
  });
  const promoteHostToTopLayer = mountPopoverHost(host);

  const activeField = createActiveFieldTracker(() => consented);
  let remoteSuggestionsActive = false;
  let remoteSuggestionStyle: SuggestionStyle | null = null;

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
    autofillOverlay.repositionProactiveHint();
  };

  const applyWindowTheme = (theme: ThemeMode, accent: string): void => {
    const palette = windowPalette(accent, theme);
    frame.dataset.theme = theme;
    frame.style.setProperty('--tw-win-bg', palette.bg);
    frame.style.setProperty('--tw-win-shadow', palette.windowShadow);
    autofillOverlay.setTheme(theme, accent);
    rememberBubble.setTheme(theme, accent);
    guidanceLayer.setTheme(theme, accent);
    circleSelect.setTheme(theme, accent);
  };
  applyWindowTheme('dark', DEFAULT_ACCENT);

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
      .catch(() => { });
  };

  // hydrate persisted geometry & custom shortcuts in parallel with asking the
  // worker whether this tab already had tabwhisker open (saves a full IPC RTT
  // on every reload and same-tab navigation).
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
      currentSettings = coerced;
      shortcuts = coerced.shortcuts;
      applyWindowTheme(coerced.theme, coerced.accent);
      autofillOverlay.setLanguage(coerced.uiLanguage);
      rememberBubble.setLanguage(coerced.uiLanguage);
      circleSelect.setLanguage(coerced.uiLanguage);
    }
    syncProactive();
    const parsed = readyReply as ContentReadyReply | undefined;
    if (parsed?.ok && parsed.open && !isOpen()) {
      setOpen(true, false);
    }
  });

  // bfcache back/forward restores revive a frozen document whose old iframe may
  // hold stale UI state or an invalidated panelAuth frameId. Reset the frozen
  // iframe and re-sync with the worker so it either stays closed or remounts
  // cleanly with fresh auth and the latest per-tab session.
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
      if (!consented) {
        stopFieldWatch();
        remoteSuggestionsActive = false;
        autofillOverlay.clear();
        autofillOverlay.hideStatus();
        autofillOverlay.clearLocalFilledMemoryValues();
        autofillOverlay.hideBannerProposal();
        autofillOverlay.hideProactiveHint();
        rememberBubble.hide();
        guidanceLayer.clear();
        circleSelect.cancel(false);
      } else if (openState) {
        startFieldWatch();
        scheduleFieldsDirty();
      }
      syncProactive();
    }
    if (SETTINGS_KEY in changes) {
      const raw = changes[SETTINGS_KEY]?.newValue;
      const coerced = raw ? coerceSettings(raw) : DEFAULT_SETTINGS;
      currentSettings = coerced;
      shortcuts = coerced.shortcuts;
      applyWindowTheme(coerced.theme, coerced.accent);
      autofillOverlay.setLanguage(coerced.uiLanguage);
      rememberBubble.setLanguage(coerced.uiLanguage);
      circleSelect.setLanguage(coerced.uiLanguage);
      syncProactive();
      scheduleFieldsDirty();
    }
  });

  // ------------------------------------------------------- show and hide

  let openState = false;
  let openRafId: number | null = null;
  let closeTimer: number | null = null;
  let fieldsDirtyTimer: number | null = null;
  let fieldWatchObserver: MutationObserver | null = null;
  let fieldWatchActive = false;

  const scheduleFieldsDirty = (): void => {
    if (!openState || !consented || fieldsDirtyTimer !== null) return;
    fieldsDirtyTimer = window.setTimeout(() => {
      fieldsDirtyTimer = null;
      if (openState && consented) {
        tellFrame({ channel: FRAME_CHANNEL, type: 'fields-dirty' });
      }
    }, 300);
  };

  const onWatchedFieldChange = (event: Event): void => {
    const target = event.target;
    if (target instanceof Element && (target === host || host.contains(target))) return;
    scheduleFieldsDirty();
  };

  const stopFieldWatch = (): void => {
    if (fieldsDirtyTimer !== null) {
      clearTimeout(fieldsDirtyTimer);
      fieldsDirtyTimer = null;
    }
    if (fieldWatchObserver) {
      fieldWatchObserver.disconnect();
      fieldWatchObserver = null;
    }
    if (fieldWatchActive) {
      fieldWatchActive = false;
      document.removeEventListener('input', onWatchedFieldChange, true);
      document.removeEventListener('change', onWatchedFieldChange, true);
    }
  };

  const startFieldWatch = (): void => {
    if (fieldWatchActive || !consented || !openState) return;
    fieldWatchActive = true;
    document.addEventListener('input', onWatchedFieldChange, { capture: true, passive: true });
    document.addEventListener('change', onWatchedFieldChange, { capture: true, passive: true });
    const root = document.documentElement ?? document.body;
    if (root && typeof MutationObserver === 'function') {
      fieldWatchObserver = new MutationObserver((records) => {
        for (const rec of records) {
          for (const node of [...rec.addedNodes, ...rec.removedNodes]) {
            if (!(node instanceof Element)) continue;
            if (node === host || host.contains(node)) continue;
            if (
              node.tagName === 'INPUT' ||
              node.tagName === 'TEXTAREA' ||
              node.tagName === 'FORM' ||
              node.querySelector?.('input, textarea, form')
            ) {
              scheduleFieldsDirty();
              return;
            }
          }
        }
      });
      fieldWatchObserver.observe(root, { childList: true, subtree: true });
    }
  };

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
      if (consented) startFieldWatch();
      scheduleFieldsDirty();
    } else {
      endGesture();
      stopFieldWatch();
      frame.dataset.open = 'false';
      delete gripsContainer.dataset.open;
      autofillOverlay.repositionProactiveHint();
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
      // the worker owns this flag; we only tell it what happened here.
      chrome.runtime
        .sendMessage({ type: 'window-state', open } satisfies RuntimeMessage)
        .catch(() => { });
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

  // Fallback tracking directly on the host sheet if a fast drag leaves the
  // iframe before pointer capture engages, so pointerup can never be lost.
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

  // ---------------------------------------------- user-editable page shortcuts

  const onPageKeyDown = (event: KeyboardEvent): void => {
    if (!event.isTrusted) return;
    if (!isRuntimeAlive()) {
      window.removeEventListener('keydown', onPageKeyDown, true);
      return;
    }
    if (event.repeat) return;

    // when active suggestions live inside a cross-origin subframe, forward
    // Esc pressed in the top frame (Tab stays normal browser Tab when focus is
    // not inside the proposed field).
    if (
      remoteSuggestionsActive &&
      !autofillOverlay.hasActiveSuggestions() &&
      remoteSuggestionStyle?.tabToAccept &&
      document.activeElement !== host
    ) {
      const dismissBinding =
        remoteSuggestionStyle.dismissShortcut ?? DEFAULT_SHORTCUTS.dismissSuggestion;
      if (dismissBinding && matchesShortcut(event, dismissBinding)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        remoteSuggestionsActive = false;
        chrome.runtime
          .sendMessage({ type: 'remote-suggestion-key', action: 'dismiss' } satisfies RuntimeMessage)
          .catch(() => { });
        return;
      }
    }

    // require at least one modifier for global page triggers so normal typing is never intercepted.
    if (!event.ctrlKey && !event.altKey && !event.metaKey) return;

    const editBinding = shortcuts.editSuggestion;
    if (editBinding && matchesShortcut(event, editBinding) && autofillOverlay.editFocusedSuggestion()) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }

    for (const action of PAGE_ACTIONS) {
      const binding = shortcuts[action];
      if (!binding) continue;
      if (matchesShortcut(event, binding)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (action === 'toggleWindow') {
          const nextOpen = !isOpen();
          setOpen(nextOpen, true);
          if (!nextOpen) {
            autofillOverlay.clear();
            guidanceLayer.clear();
            circleSelect.cancel(false);
          }
          return;
        }
        chrome.runtime
          .sendMessage({ type: 'shortcut-triggered', action } satisfies RuntimeMessage)
          .catch(() => { });
        return;
      }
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
          // If the iframe reloaded (e.g. host DOM re-attached after page hydration)
          // or an earlier SW wake registration failed, mint & register a fresh nonce.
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
        autofillOverlay.clear();
        guidanceLayer.clear();
        circleSelect.cancel(false);
        chrome.runtime.sendMessage({ type: 'close-window' } satisfies RuntimeMessage).catch(() => { });
        break;
      default:
        break;
    }
  });

  // ----------------------------------------------- messages from the worker

  const TOP_FRAME_CONSENTED_MESSAGES = new Set<string>([
    'snapshot-page',
    'count-page-fields',
    'read-page-context',
    'get-local-filled-values',
    'show-remember-bubble',
    'set-suggestions',
    'set-remote-suggestions',
    'accept-suggestions',
    'apply-autofill',
    'undo-autofill',
    'set-guidance',
    'start-circle-select',
    'read-active-field',
    'replace-active-field',
  ]);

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
        clearCropRevealTimer();
        setLayersConcealed(true);
        requestAnimationFrame(() => {
          requestAnimationFrame(() => sendResponse({ ok: true } satisfies AckReply));
        });
        return true;

      case 'reveal-after-capture':
        clearCropRevealTimer();
        setLayersConcealed(false);
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'snapshot-page': {
        try {
          const snapshot = captureDomSnapshot(host, message.scope ?? 'viewport');
          const recentMemoryFills = autofillOverlay.getLocalFilledMemoryValues();
          sendResponse({
            ok: true,
            snapshot,
            ...(recentMemoryFills.length > 0 ? { recentMemoryFills } : {}),
          } satisfies SnapshotReply);
        } catch (error) {
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : 'could not inspect page fields.',
          } satisfies SnapshotReply);
        }
        return false;
      }

      case 'read-page-context': {
        try {
          const text = extractStructuredPageContext(HOST_ID);
          const recentMemoryFills = autofillOverlay.getLocalFilledMemoryValues();
          sendResponse({
            ok: true,
            text,
            title: document.title || '',
            url: location.href,
            ...(recentMemoryFills.length > 0 ? { recentMemoryFills } : {}),
          } satisfies PageContextReply);
        } catch (error) {
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : 'could not read page text.',
          } satisfies PageContextReply);
        }
        return false;
      }

      case 'get-local-filled-values':
        sendResponse({
          ok: true,
          memory: autofillOverlay.getLocalFilledMemoryValues(),
          ai: [],
        });
        return false;

      case 'show-remember-bubble':
        promoteHostToTopLayer();
        rememberBubble.show(message.state);
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'hide-remember-bubble':
        rememberBubble.hide();
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'set-suggestions':
        promoteHostToTopLayer();
        remoteSuggestionsActive = false;
        autofillOverlay.setSuggestions(
          message.plan,
          {
            ...message.style,
            catActionShortcut: message.style.catActionShortcut ?? shortcuts.catAction,
            editSuggestionShortcut: message.style.editSuggestionShortcut ?? shortcuts.editSuggestion,
          },
          {
            focusFirst: message.focusFirst === true,
            ...(message.source ? { source: message.source } : {}),
          },
        );
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'confirm-all-suggestions':
        void (async () => {
          if (autofillOverlay.hasActiveSuggestions()) {
            const res = await autofillOverlay.confirmAll(message.fromKey === true);
            sendResponse({ ok: true, ...res } satisfies CatActionCheckReply);
            return;
          }
          sendResponse({ ok: true, handled: false } satisfies CatActionCheckReply);
        })();
        return true;

      case 'edit-suggestion':
        sendResponse({ ok: autofillOverlay.editFocusedSuggestion() } satisfies AckReply);
        return false;

      case 'cat-action-check':
        void (async () => {
          promoteHostToTopLayer();
          const res = await proactiveWatcher.handleCatActionCheck(message.scanBanner === true);
          sendResponse(res);
        })();
        return true;

      case 'count-page-fields':
        void (async () => {
          if (currentSettings.autofillMode === 'off') {
            sendResponse({
              ok: true,
              status: 'blocked',
              blockedReason: 'off',
              known: 0,
              total: 0,
            } satisfies FieldCountReply);
            return;
          }
          const safety = evaluatePageSafety({
            url: location.href,
            title: document.title,
            blockedDomains: currentSettings.blockedDomains,
          });
          if (!safety.allowAutofill || safety.category === 'quizzes' || safety.category === 'emails') {
            sendResponse({
              ok: true,
              status: 'blocked',
              blockedReason: 'site',
              known: 0,
              total: 0,
            } satisfies FieldCountReply);
            return;
          }
          try {
            const res = await scanLocalPageFields({
              hostEl: host,
              hostId: HOST_ID,
              loadMemory,
              topDomain: topLevelDomain(location.href),
              minEmptyPerGroup: 1,
              minMatchedPerGroup: 1,
              skipBlockedTitles: false,
              requirePersonField: false,
              checkAnyCardField: async () => {
                const cardReply = (await chrome.runtime
                  .sendMessage({ type: 'has-any-card-field' } satisfies RuntimeMessage)
                  .catch(() => null)) as CardFieldCheckReply | null;
                return Boolean(cardReply?.hasCard);
              },
            });
            if (!res) {
              sendResponse({ ok: true, status: 'unavailable', known: 0, total: 0 } satisfies FieldCountReply);
              return;
            }
            sendResponse({
              ok: true,
              status: res.status,
              ...(res.blockedReason ? { blockedReason: res.blockedReason } : {}),
              ...(res.hasLargeIframe ? { hasLargeIframe: true } : {}),
              known: res.known,
              total: res.total,
            } satisfies FieldCountReply);
          } catch {
            sendResponse({ ok: true, status: 'unavailable', known: 0, total: 0 } satisfies FieldCountReply);
          }
        })();
        return true;

      case 'check-card-field':
        sendResponse({
          ok: true,
          hasCard: hasCardFieldInDocument(host, HOST_ID),
        } satisfies CardFieldCheckReply);
        return false;

      case 'set-remote-suggestions':
        remoteSuggestionsActive = message.active;
        if (message.style) remoteSuggestionStyle = message.style;
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'update-suggestion-style': {
        const mergedStyle = {
          ...message.style,
          catActionShortcut: message.style.catActionShortcut ?? shortcuts.catAction,
          editSuggestionShortcut: message.style.editSuggestionShortcut ?? shortcuts.editSuggestion,
        };
        if (remoteSuggestionsActive) remoteSuggestionStyle = mergedStyle;
        autofillOverlay.updateStyle(mergedStyle);
        sendResponse({ ok: true } satisfies AckReply);
        return false;
      }

      case 'clear-suggestions':
        remoteSuggestionsActive = false;
        autofillOverlay.clear();
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'accept-suggestions':
        void (async () => {
          if (autofillOverlay.hasActiveSuggestions()) {
            await autofillOverlay.acceptCurrent();
          }
          sendResponse({ ok: true } satisfies AckReply);
        })();
        return true;

      case 'dismiss-suggestions':
        remoteSuggestionsActive = false;
        autofillOverlay.dismissCurrent();
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'autofill-status':
        if (message.enabled !== false) promoteHostToTopLayer();
        autofillOverlay.showStatus(
          message.text,
          message.tone,
          message.overlayOpacity,
          message.accent,
          message.enabled !== false,
        );
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'apply-autofill': {
        void (async () => {
          remoteSuggestionsActive = false;
          autofillOverlay.clear();
          const result = await executeAutofillActions(message.plan, {
            hostEl: host,
          });
          const appliedIndices = result.outcomes
            .filter((o) => o.status === 'applied')
            .map((o) => o.index);
          const appliedSet = new Set(appliedIndices);
          const memoryRecs: FilledValueRecord[] = [];
          for (const action of message.plan.actions) {
            if (action.op !== 'fill' || !appliedSet.has(action.index)) continue;
            const val = (action.value ?? '').trim();
            if (!val) continue;
            const resolved = resolveSnapshotElement(message.plan.snapshotId, action.index);
            if (resolved) catController.recordAutoFilled(resolved.element, val);
            if (message.source === 'memory') {
              const scope = detectPersonScope(action.label);
              const qKey = questionKeyForLabel(action.label ?? '', scope) ?? `${scope}:other`;
              memoryRecs.push({ value: val, category: slotCategoryForKey(qKey, val) });
            }
          }
          if (memoryRecs.length > 0) {
            autofillOverlay.recordLocalFilledMemoryValues(memoryRecs);
          }
          if (appliedIndices.length > 0) {
            autofillOverlay.flashApplied(message.plan.snapshotId, appliedIndices);
          }
          sendResponse(result);
        })();
        return true;
      }

      case 'undo-autofill':
        remoteSuggestionsActive = false;
        autofillOverlay.clear();
        sendResponse(undoAutofill(message.applyId));
        return false;

      case 'set-guidance':
        promoteHostToTopLayer();
        guidanceLayer.setMarks(message.marks, message.accent);
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'clear-guidance':
        guidanceLayer.clear();
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'start-circle-select':
        promoteHostToTopLayer();
        circleSelect.start(message.accent || DEFAULT_ACCENT);
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'cancel-circle-select':
        circleSelect.cancel(false);
        sendResponse({ ok: true } satisfies AckReply);
        return false;

      case 'read-active-field':
        sendResponse(activeField.read());
        return false;

      case 'replace-active-field':
        sendResponse(activeField.replace(message.value));
        return false;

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

  // a page that unloads takes the window with it; make sure the last position
  // is not lost in the process.
  window.addEventListener('pagehide', () => {
    endGesture();
    stopFieldWatch();
    clearCropRevealTimer();
    proactiveWatcher.dispose();
    catController.dispose();
    autofillOverlay.hideBannerProposal();
    autofillOverlay.hideProactiveHint();
    autofillOverlay.clearLocalFilledMemoryValues();
    autofillOverlay.clear();
    guidanceLayer.clear();
    circleSelect.cancel(false);
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
      if (isRuntimeAlive() && consented && geom.preferred) {
        void chrome.storage.local.set({ [GEOMETRY_KEY]: geom.preferred });
      }
    }
  });
}
