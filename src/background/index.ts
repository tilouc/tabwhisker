// the service worker.
//
// it owns one piece of truth the rest of the extension cannot keep for itself:
// whether the floating window is meant to be showing. a content script dies on
// every navigation, so that flag lives here, in session storage, and the worker
// puts the window back when the user moves to another page or tab.
//
// it also does the two things only it can do: capture the visible tab, and
// inject the content script.

import {
  EMPTY_PENDING,
  isInjectable,
  queuePending,
  type AckReply,
  type AutofillResult,
  type CaptureReply,
  type Pending,
  type Quote,
  type RuntimeMessage,
  type SnapshotReply,
  type TriggeredShortcutAction,
  type UiCommand,
  type UndoResult,
} from '~/shared/protocol';
import { loadSettings } from '~/shared/settings';
import { runCdpTrustedInput } from './cdp';
import { runHeadlessAutofill } from './headless-autofill';

const OPEN_KEY = 'window-open';
const PENDING_KEY = 'pending-work';
const MENU_ID = 'tabwhisker-ask-about-selection';
let pendingCircle: Extract<RuntimeMessage, { type: 'circle-captured' }> | null = null;

/** long enough for the page to composite one frame with the window hidden. */
const PAINT_DELAY_MS = 40;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------- open state

async function isOpen(): Promise<boolean> {
  const stored = await chrome.storage.session.get(OPEN_KEY);
  return stored[OPEN_KEY] === true;
}

async function setOpen(open: boolean): Promise<void> {
  await chrome.storage.session.set({ [OPEN_KEY]: open });
}

async function readPending(): Promise<Pending> {
  const stored = await chrome.storage.session.get(PENDING_KEY);
  const value = stored[PENDING_KEY] as Partial<Pending> | undefined;
  if (!value || !Array.isArray(value.commands)) return EMPTY_PENDING;
  return value.quote
    ? { commands: value.commands, quote: value.quote }
    : { commands: value.commands };
}

/**
 * queues work for the ui and nudges it. the ui always drains through
 * `panel-ready`, so a command fired before it mounted and one fired after it
 * did travel the same path, and neither can be applied twice.
 */
async function enqueue(addition: Partial<Pending>): Promise<void> {
  const next = queuePending(await readPending(), addition);
  await chrome.storage.session.set({ [PENDING_KEY]: next });
  // no receiver yet is the normal case here, not an error.
  chrome.runtime.sendMessage({ type: 'ui-poke' } satisfies RuntimeMessage).catch(() => {});
}

// ------------------------------------------------------------------- plumbing

async function activeTab(): Promise<chrome.tabs.Tab | null> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab ?? null;
}

/** a tab's content script may be gone, or never have been there. */
async function tell(tabId: number, message: RuntimeMessage): Promise<unknown> {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    return null;
  }
}

/**
 * makes sure the content script is running in a tab. it guards itself against
 * being loaded twice, so re-running the file is cheap and always safe.
 */
async function ensureInjected(tab: chrome.tabs.Tab): Promise<boolean> {
  if (tab.id === undefined || !isInjectable(tab.url)) return false;
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
    return true;
  } catch {
    return false;
  }
}

async function showIn(tab: chrome.tabs.Tab): Promise<boolean> {
  if (!(await ensureInjected(tab))) return false;
  await tell(tab.id!, { type: 'show-window' });
  return true;
}

/** opens the window in the current tab, remembering that it should stay open. */
async function openWindow(): Promise<boolean> {
  const tab = await activeTab();
  if (!tab) return false;
  const shown = await showIn(tab);
  if (shown) await setOpen(true);
  return shown;
}

async function closeWindow(tabId?: number): Promise<void> {
  await setOpen(false);
  const id = tabId ?? (await activeTab())?.id;
  if (id !== undefined) await tell(id, { type: 'hide-window' });
}

async function toggleWindow(): Promise<void> {
  if (await isOpen()) await closeWindow();
  else await openWindow();
}

/**
 * a shortcut that needs the ui. opening is unconditional: the window may be
 * flagged open and still be absent from this tab, and showing one that is
 * already there costs nothing.
 */
async function commandToUi(command: UiCommand): Promise<void> {
  await openWindow();
  await enqueue({ commands: [command] });
}

// -------------------------------------------------------------------- capture

/**
 * the window must not be in its own screenshot, so the content script hides it,
 * confirms the page has painted without it, and only then does the capture run.
 */
async function captureTab(
  tab: chrome.tabs.Tab,
  includeSnapshot = true,
): Promise<CaptureReply> {
  if (tab.id === undefined) return { ok: false, error: 'no tab to capture.' };
  if (!isInjectable(tab.url)) {
    return { ok: false, error: 'this page cannot be captured by an extension.' };
  }

  await tell(tab.id, { type: 'conceal-for-capture' });
  await delay(PAINT_DELAY_MS);
  try {
    let snapshot = null;
    if (includeSnapshot) {
      const snapReply = (await tell(tab.id, { type: 'snapshot-page' })) as SnapshotReply | null;
      if (snapReply?.ok) snapshot = snapReply.snapshot;
    }
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    return { ok: true, dataUrl, snapshot };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'the capture failed.';
    return { ok: false, error: message.toLowerCase() };
  } finally {
    await tell(tab.id, { type: 'reveal-after-capture' });
  }
}

async function resolveTargetTab(sender: chrome.runtime.MessageSender): Promise<chrome.tabs.Tab | null> {
  if (sender.tab?.id !== undefined) {
    if (sender.tab.active === false) return null;
    return sender.tab;
  }
  return activeTab();
}

// prevents double-firing if a user triggers both a chrome manifest command and
// an in-page shortcut binding for the same action within 250ms.
const recentActions = new Map<string, number>();
function dedupeAction(key: string): boolean {
  const now = Date.now();
  const prev = recentActions.get(key) ?? 0;
  if (now - prev < 250) return false;
  recentActions.set(key, now);
  return true;
}

async function triggerDirectAutofill(tab?: chrome.tabs.Tab | null): Promise<void> {
  const target = tab ?? (await activeTab());
  if (!target) return;
  await runHeadlessAutofill(target, {
    ensureInjected,
    tell,
    captureTab,
    openWindow,
  });
}

async function triggerDirectUndo(tab?: chrome.tabs.Tab | null): Promise<void> {
  const target = tab ?? (await activeTab());
  if (!target?.id) return;
  const [reply, settings] = await Promise.all([
    tell(target.id, { type: 'undo-autofill' }) as Promise<UndoResult | null>,
    loadSettings(),
  ]);
  const text = reply?.ok
    ? `undid ${reply.restoredCount} field${reply.restoredCount === 1 ? '' : 's'}.`
    : (reply?.error ?? 'nothing to undo.');
  void tell(target.id, {
    type: 'autofill-status',
    text,
    tone: reply?.ok ? 'good' : 'bad',
    overlayOpacity: settings.autofillOverlayOpacity,
    accent: settings.accent,
  });
}

async function dispatchShortcutAction(
  action: TriggeredShortcutAction,
  tab?: chrome.tabs.Tab | null,
): Promise<void> {
  if (!dedupeAction(action)) return;
  switch (action) {
    case 'toggleWindow':
      await toggleWindow();
      break;
    case 'autofill':
      await triggerDirectAutofill(tab);
      break;
    case 'circleSelect': {
      const target = tab ?? (await activeTab());
      if (target?.id !== undefined && (await ensureInjected(target))) {
        const settings = await loadSettings();
        await tell(target.id, { type: 'start-circle-select', accent: settings.accent });
      }
      break;
    }
    case 'capture':
      await commandToUi('capture');
      break;
    case 'solve':
      await commandToUi('solve');
      break;
    case 'reset':
      await commandToUi('reset');
      break;
    case 'undoAutofill':
      await triggerDirectUndo(tab);
      break;
  }
}

// ------------------------------------------------------------------- wiring up

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: 'ask tabwhisker about "%s"',
      contexts: ['selection'],
    });
  });

  // inject content.js into already-open web tabs so direct shortcuts work
  // immediately after installing or reloading without forcing a page refresh.
  void chrome.tabs
    .query({ url: ['http://*/*', 'https://*/*'] })
    .then((tabs) => Promise.all(tabs.map((tab) => ensureInjected(tab))))
    .catch(() => {});
});

chrome.action.onClicked.addListener(() => {
  void toggleWindow();
});

chrome.commands.onCommand.addListener((command, tab) => {
  switch (command) {
    case 'toggle-window':
      void dispatchShortcutAction('toggleWindow', tab);
      break;
    case 'capture':
      void dispatchShortcutAction('capture', tab);
      break;
    case 'solve':
      void dispatchShortcutAction('solve', tab);
      break;
    case 'autofill':
      void dispatchShortcutAction('autofill', tab);
      break;
    case 'reset':
      void dispatchShortcutAction('reset', tab);
      break;
    default:
      break;
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== MENU_ID || !info.selectionText) return;
  const quote: Quote = {
    text: info.selectionText,
    pageTitle: tab?.title ?? '',
    pageUrl: info.pageUrl ?? tab?.url ?? '',
  };
  void (async () => {
    await openWindow();
    await enqueue({ quote });
  })();
});

chrome.runtime.onMessage.addListener((message: RuntimeMessage, sender, sendResponse) => {
  switch (message.type) {
    case 'panel-ready': {
      void (async () => {
        // only the active tab's panel should drain queued commands/quotes so an
        // open window in a background tab cannot steal work meant for the front.
        if (sender.tab && !sender.tab.active) {
          sendResponse(EMPTY_PENDING);
          return;
        }
        const pending = await readPending();
        await chrome.storage.session.remove(PENDING_KEY);
        sendResponse(pending);
        if (pendingCircle) {
          const payload = pendingCircle;
          pendingCircle = null;
          setTimeout(() => {
            chrome.runtime.sendMessage(payload).catch(() => {});
          }, 40);
        }
      })();
      return true;
    }

    case 'capture-tab': {
      void (async () => {
        // a message from the ui iframe carries the tab it is floating over.
        const tab = await resolveTargetTab(sender);
        sendResponse(
          tab
            ? await captureTab(tab, message.includeSnapshot !== false)
            : { ok: false, error: 'no active tab.' },
        );
      })();
      return true;
    }

    case 'snapshot-page':
    case 'set-suggestions':
    case 'update-suggestion-style':
    case 'clear-suggestions':
    case 'set-guidance':
    case 'clear-guidance':
    case 'start-circle-select':
    case 'cancel-circle-select':
    case 'read-active-field':
    case 'replace-active-field': {
      void (async () => {
        const tab = await resolveTargetTab(sender);
        if (!tab?.id) {
          sendResponse({ ok: false, error: 'no active tab.' } satisfies AckReply);
          return;
        }
        const reply = (await tell(tab.id, message)) as AckReply | SnapshotReply | null;
        sendResponse(reply ?? { ok: false, error: 'page script unavailable.' });
      })();
      return true;
    }

    case 'circle-selected': {
      void (async () => {
        const tab = await resolveTargetTab(sender);
        if (!tab?.id) {
          sendResponse({ ok: false, error: 'no active tab.' } satisfies AckReply);
          return;
        }
        const captured = await captureTab(tab, true);
        if (captured.ok) {
          const circlePayload: Extract<RuntimeMessage, { type: 'circle-captured' }> = {
            type: 'circle-captured',
            dataUrl: captured.dataUrl,
            rect: message.rect,
            ...(message.snappedText ? { snappedText: message.snappedText } : {}),
            snapshot: captured.snapshot ?? null,
          };
          const wasOpen = await isOpen();
          await showIn(tab);
          await setOpen(true);
          if (wasOpen) {
            pendingCircle = null;
            await delay(40);
            chrome.runtime.sendMessage(circlePayload).catch(() => {
              pendingCircle = circlePayload;
            });
          } else {
            // freshly mounted iframe drains this cleanly on `panel-ready`.
            pendingCircle = circlePayload;
          }
        }
        sendResponse({ ok: captured.ok } satisfies AckReply);
      })();
      return true;
    }

    case 'open-mic-permission': {
      void chrome.tabs
        .create({ url: chrome.runtime.getURL('panel.html?mic=1') })
        .catch(() => {});
      sendResponse({ ok: true } satisfies AckReply);
      return false;
    }

    case 'shortcut-triggered': {
      void (async () => {
        const tab = await resolveTargetTab(sender);
        await dispatchShortcutAction(message.action, tab);
        sendResponse({ ok: true } satisfies AckReply);
      })();
      return true;
    }

    case 'open-chrome-shortcuts': {
      void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }).catch(() => {});
      sendResponse({ ok: true } satisfies AckReply);
      return false;
    }

    case 'apply-autofill': {
      void (async () => {
        const tab = await resolveTargetTab(sender);
        if (!tab?.id) {
          sendResponse({
            ok: false,
            appliedCount: 0,
            totalCount: message.plan.actions.length,
            outcomes: [],
            error: 'no active tab.',
          } satisfies AutofillResult);
          return;
        }
        const reply = (await tell(tab.id, message)) as AutofillResult | null;
        sendResponse(
          reply ?? {
            ok: false,
            appliedCount: 0,
            totalCount: message.plan.actions.length,
            outcomes: [],
            error: 'page script unavailable.',
          },
        );
      })();
      return true;
    }

    case 'undo-autofill': {
      void (async () => {
        const tab = await resolveTargetTab(sender);
        if (!tab?.id) {
          sendResponse({ ok: false, restoredCount: 0, error: 'no active tab.' } satisfies UndoResult);
          return;
        }
        const reply = (await tell(tab.id, message)) as UndoResult | null;
        sendResponse(reply ?? { ok: false, restoredCount: 0, error: 'page script unavailable.' });
      })();
      return true;
    }

    case 'cdp-trusted-input': {
      void (async () => {
        const tab = sender.tab;
        if (!tab?.id || tab.active === false) {
          sendResponse({ ok: false, error: 'active tab required for cdp input.' } satisfies AckReply);
          return;
        }
        sendResponse(await runCdpTrustedInput(tab.id, message.request));
      })();
      return true;
    }

    case 'close-window': {
      void (async () => {
        await closeWindow(sender.tab?.id);
        sendResponse({ ok: true } satisfies AckReply);
      })();
      return true;
    }

    case 'window-state': {
      // the content script tells us what it did; the flag lives here because a
      // content script cannot write session storage.
      void setOpen(message.open);
      sendResponse({ ok: true } satisfies AckReply);
      return false;
    }

    default:
      return false;
  }
});

// the window follows the user: back after a navigation, and into whichever tab
// they switch to, as long as it was left open.

chrome.tabs.onUpdated.addListener((_tabId, info, tab) => {
  if (info.status !== 'complete') return;
  void (async () => {
    if (!(await isOpen())) return;
    if (!tab.active) return;
    await showIn(tab);
  })();
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void (async () => {
    if (!(await isOpen())) return;
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab) await showIn(tab);
  })();
});
