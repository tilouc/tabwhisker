// the service worker.
//
// it owns the per-tab open flag (so the floating window survives reloads and
// same-tab navigations), panel authentication, consent gating, safe top-frame
// page text reads for `ask`, and the lazy Host font bytes endpoint.

import hostFontUrl from '@fontsource-variable/host-grotesk/files/host-grotesk-latin-wght-normal.woff2?url';
import { BUILD_ID } from '~/shared/build-id';
import { CONSENT_KEY, isConsented, revokeConsent } from '~/shared/consent';
import { runOneTimeLegacyUpgrade } from '~/shared/memory';
import {
  isInjectable,
  isValidMountNonce,
  type AckReply,
  type ContentReadyReply,
  type HostFontReply,
  type PageContextReply,
  type PageStatusReply,
  type PanelReadyReply,
  type RuntimeMessage,
  type TabContextReply,
} from '~/shared/protocol';
import {
  coerceSettings,
  loadSettings,
  saveSettings,
  SETTINGS_KEY,
} from '~/shared/settings';
import { evaluatePageSafety } from '~/shared/site-guard';
import { clearTabSession, tabSessionStorageKey } from '~/shared/tab-session';

let cachedHostFontBase64: string | null = null;
let hostFontLoadPromise: Promise<HostFontReply> | null = null;

async function readHostFontBase64(): Promise<HostFontReply> {
  if (cachedHostFontBase64) return { ok: true, base64: cachedHostFontBase64 };
  if (hostFontLoadPromise) return hostFontLoadPromise;
  hostFontLoadPromise = (async (): Promise<HostFontReply> => {
    try {
      const url = new URL(hostFontUrl, chrome.runtime.getURL('/')).href;
      const res = await fetch(url);
      if (!res.ok) return { ok: false };
      const bytes = new Uint8Array(await res.arrayBuffer());
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
      }
      cachedHostFontBase64 = btoa(binary);
      return { ok: true, base64: cachedHostFontBase64 };
    } catch {
      return { ok: false };
    } finally {
      hostFontLoadPromise = null;
    }
  })();
  return hostFontLoadPromise;
}

const OPEN_TABS_KEY = 'open-tabs';
const PANEL_AUTH_KEY = 'panel-auth';
const MAX_PANEL_AUTH_ENTRIES = 64;
const MAX_OPEN_TABS = 64;
const FRAME_REUSE_TTL_MS = 15_000;

interface TimestampedNonce {
  nonce: string;
  at: number;
}

interface TimestampedVerified {
  frameId: number;
  at: number;
}

interface PanelAuthStore {
  nonces: Record<string, TimestampedNonce>;
  verified: Record<string, TimestampedVerified>;
}

let panelAuthCache: PanelAuthStore | null = null;
let panelAuthLock: Promise<unknown> = Promise.resolve();

function withPanelAuthLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = panelAuthLock.then(fn, fn);
  panelAuthLock = next.catch(() => {});
  return next;
}

async function loadPanelAuth(): Promise<PanelAuthStore> {
  if (panelAuthCache) return panelAuthCache;
  try {
    const stored = await chrome.storage.session.get(PANEL_AUTH_KEY);
    const raw = stored[PANEL_AUTH_KEY] as
      | { nonces?: Record<string, unknown>; verified?: Record<string, unknown> }
      | undefined;
    const nonces: Record<string, TimestampedNonce> = {};
    const verified: Record<string, TimestampedVerified> = {};
    if (raw?.nonces && typeof raw.nonces === 'object') {
      for (const [k, v] of Object.entries(raw.nonces)) {
        if (!/^\d+$/.test(k)) continue;
        if (isValidMountNonce(v)) {
          nonces[k] = { nonce: v, at: 0 };
        } else if (v && typeof v === 'object') {
          const entry = v as Partial<TimestampedNonce>;
          if (isValidMountNonce(entry.nonce)) {
            nonces[k] = {
              nonce: entry.nonce,
              at: typeof entry.at === 'number' && Number.isFinite(entry.at) ? entry.at : 0,
            };
          }
        }
      }
    }
    if (raw?.verified && typeof raw.verified === 'object') {
      for (const [k, v] of Object.entries(raw.verified)) {
        if (!/^\d+$/.test(k)) continue;
        if (typeof v === 'number' && Number.isInteger(v) && v > 0) {
          verified[k] = { frameId: v, at: 0 };
        } else if (v && typeof v === 'object') {
          const entry = v as Partial<TimestampedVerified>;
          if (typeof entry.frameId === 'number' && Number.isInteger(entry.frameId) && entry.frameId > 0) {
            verified[k] = {
              frameId: entry.frameId,
              at: typeof entry.at === 'number' && Number.isFinite(entry.at) ? entry.at : 0,
            };
          }
        }
      }
    }
    panelAuthCache = { nonces, verified };
  } catch {
    panelAuthCache = { nonces: {}, verified: {} };
  }
  return panelAuthCache;
}

async function savePanelAuth(auth: PanelAuthStore): Promise<void> {
  for (const map of [auth.nonces, auth.verified]) {
    const keys = Object.keys(map);
    if (keys.length > MAX_PANEL_AUTH_ENTRIES) {
      for (const staleKey of keys.slice(0, keys.length - MAX_PANEL_AUTH_ENTRIES)) {
        delete map[staleKey];
      }
    }
  }
  panelAuthCache = auth;
  if (await isConsented()) {
    await chrome.storage.session.set({ [PANEL_AUTH_KEY]: auth }).catch(() => {});
  }
}

async function clearPanelAuthForTab(tabId: number, beforeTimestamp?: number): Promise<void> {
  await withPanelAuthLock(async () => {
    const key = String(tabId);
    const auth = await loadPanelAuth();
    let changed = false;
    const existingNonce = auth.nonces[key];
    if (existingNonce && (beforeTimestamp === undefined || existingNonce.at < beforeTimestamp)) {
      delete auth.nonces[key];
      changed = true;
    }
    const existingVerified = auth.verified[key];
    if (
      existingVerified &&
      (beforeTimestamp === undefined || existingVerified.at < beforeTimestamp)
    ) {
      delete auth.verified[key];
      changed = true;
    }
    if (changed) await savePanelAuth(auth);
  });
}

function isOwnExtension(sender: chrome.runtime.MessageSender): boolean {
  return typeof chrome.runtime.id === 'string' && sender.id === chrome.runtime.id;
}

function isExtensionPageSender(sender: chrome.runtime.MessageSender): boolean {
  if (!isOwnExtension(sender)) return false;
  const origin = `chrome-extension://${chrome.runtime.id}/`;
  return typeof sender.url === 'string' && sender.url.startsWith(origin);
}

function isTopLevelExtensionPage(sender: chrome.runtime.MessageSender): boolean {
  if (!isExtensionPageSender(sender)) return false;
  if (!sender.tab) return true;
  const origin = `chrome-extension://${chrome.runtime.id}/`;
  return (
    sender.frameId === 0 &&
    typeof sender.tab.url === 'string' &&
    sender.tab.url.startsWith(origin)
  );
}

function isTopFrameContentSender(sender: chrome.runtime.MessageSender): boolean {
  return isOwnExtension(sender) && sender.tab?.id !== undefined && sender.frameId === 0;
}

async function isAuthorizedPanelSender(sender: chrome.runtime.MessageSender): Promise<boolean> {
  if (!isExtensionPageSender(sender)) return false;
  if (isTopLevelExtensionPage(sender)) return true;
  const tabId = sender.tab?.id;
  const frameId = sender.frameId;
  if (tabId === undefined || typeof frameId !== 'number' || frameId <= 0) return false;
  const auth = await loadPanelAuth();
  return auth.verified[String(tabId)]?.frameId === frameId;
}

let openTabsCache: Set<number> | null = null;
let openTabsLock: Promise<unknown> = Promise.resolve();

function withOpenTabsLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = openTabsLock.then(fn, fn);
  openTabsLock = next.catch(() => {});
  return next;
}

async function loadOpenTabs(): Promise<Set<number>> {
  if (openTabsCache) return openTabsCache;
  try {
    const stored = await chrome.storage.session.get(OPEN_TABS_KEY);
    const raw = stored[OPEN_TABS_KEY];
    const next = new Set<number>();
    if (Array.isArray(raw)) {
      for (const id of raw) {
        if (typeof id === 'number' && Number.isInteger(id) && id >= 0) {
          next.add(id);
        }
      }
    }
    openTabsCache = next;
  } catch {
    openTabsCache = new Set<number>();
  }
  return openTabsCache;
}

async function isOpenForTab(tabId: number): Promise<boolean> {
  const tabs = await loadOpenTabs();
  return tabs.has(tabId);
}

async function setOpenForTab(tabId: number, open: boolean): Promise<void> {
  await withOpenTabsLock(async () => {
    const tabs = await loadOpenTabs();
    const had = tabs.has(tabId);
    if (open) {
      if (had) tabs.delete(tabId);
      tabs.add(tabId);
      while (tabs.size > MAX_OPEN_TABS) {
        const oldest = tabs.values().next().value;
        if (typeof oldest === 'number') tabs.delete(oldest);
        else break;
      }
    } else if (!had) {
      return;
    } else {
      tabs.delete(tabId);
    }
    if (await isConsented()) {
      await chrome.storage.session.set({ [OPEN_TABS_KEY]: [...tabs] }).catch(() => {});
    }
  });
}

interface TabFrameState {
  topInjectedAt: number;
}

const tabFrames = new Map<number, TabFrameState>();

function getTabFrameState(tabId: number): TabFrameState {
  let state = tabFrames.get(tabId);
  if (!state) {
    state = { topInjectedAt: 0 };
    tabFrames.set(tabId, state);
  }
  return state;
}

async function activeTab(): Promise<chrome.tabs.Tab | null> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab ?? null;
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise<T>((resolve) => {
    const timer = setTimeout(() => resolve(fallback), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(fallback);
      },
    );
  });
}

/** sends a runtime message to one explicit frame inside a tab (default: top frame 0). */
async function tellFrame(
  tabId: number,
  frameId: number,
  message: RuntimeMessage,
  timeoutMs?: number,
): Promise<unknown> {
  const send = chrome.tabs.sendMessage(tabId, message, { frameId }).catch(() => null);
  return timeoutMs ? withTimeout(send, timeoutMs, null) : send;
}

/** fast top-frame-only injection (never stalls on slow third-party ad iframes). */
async function ensureTopFrameInjected(tab: chrome.tabs.Tab): Promise<boolean> {
  if (tab.id === undefined || !isInjectable(tab.url)) return false;
  const state = getTabFrameState(tab.id);
  if (state.topInjectedAt > 0 && Date.now() - state.topInjectedAt < FRAME_REUSE_TTL_MS) {
    return true;
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, frameIds: [0] },
      files: ['content.js'],
    });
  } catch {
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
    } catch {
      return false;
    }
  }
  state.topInjectedAt = Date.now();
  return true;
}

async function showIn(tab: chrome.tabs.Tab): Promise<boolean> {
  if (tab.id === undefined || !isInjectable(tab.url)) return false;
  let reply = await tellFrame(tab.id, 0, { type: 'show-window' }, 350);
  if (reply !== null) {
    getTabFrameState(tab.id).topInjectedAt = Date.now();
    return true;
  }
  getTabFrameState(tab.id).topInjectedAt = 0;
  if (!(await ensureTopFrameInjected(tab))) return false;
  reply = await tellFrame(tab.id, 0, { type: 'show-window' });
  return reply !== null;
}

async function openWindow(targetTab?: chrome.tabs.Tab | null): Promise<boolean> {
  const tab = targetTab?.id !== undefined ? targetTab : await activeTab();
  if (!tab?.id) return false;
  const shown = await showIn(tab);
  if (shown) await setOpenForTab(tab.id, true);
  return shown;
}

async function closeWindow(tabId?: number): Promise<void> {
  const id = tabId ?? (await activeTab())?.id;
  if (id === undefined) return;
  await setOpenForTab(id, false);
  await tellFrame(id, 0, { type: 'hide-window' });
}

async function toggleWindow(targetTab?: chrome.tabs.Tab | null): Promise<void> {
  const tab = targetTab?.id !== undefined ? targetTab : await activeTab();
  if (!tab?.id) return;
  if (await isOpenForTab(tab.id)) await closeWindow(tab.id);
  else await openWindow(tab);
}

async function resolveTargetTab(sender: chrome.runtime.MessageSender): Promise<chrome.tabs.Tab | null> {
  if (isTopLevelExtensionPage(sender)) {
    return activeTab();
  }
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
  if (recentActions.size > 32) {
    for (const [k, ts] of recentActions) {
      if (now - ts > 5000) recentActions.delete(k);
    }
  }
  const prev = recentActions.get(key) ?? 0;
  if (now - prev < 250) return false;
  recentActions.set(key, now);
  return true;
}

// ------------------------------------------------------------------- wiring up

const CHROME_AI_DEFAULT_MIGRATION_KEY = 'migrated-chrome-ai-default-v1';

async function ensureChromeAiDefaultOnce(): Promise<void> {
  try {
    const stored = await chrome.storage.local.get([CHROME_AI_DEFAULT_MIGRATION_KEY, SETTINGS_KEY]);
    if (stored[CHROME_AI_DEFAULT_MIGRATION_KEY] === true) return;
    if (!(SETTINGS_KEY in stored)) return;
    const current = coerceSettings(stored[SETTINGS_KEY]);
    if (current.provider !== 'chrome-ai') {
      await saveSettings({ ...current, provider: 'chrome-ai' });
    }
    await chrome.storage.local.set({ [CHROME_AI_DEFAULT_MIGRATION_KEY]: true });
  } catch {
    // non-fatal if storage is unavailable
  }
}

async function setConsentBadge(consentedNow: boolean): Promise<void> {
  try {
    if (consentedNow) {
      await chrome.action?.setBadgeText?.({ text: '' });
    } else {
      await chrome.action?.setBadgeBackgroundColor?.({ color: '#d42675' });
      await chrome.action?.setBadgeText?.({ text: '!' });
    }
  } catch {
    // ignore in environments without chrome.action
  }
}

function clearRuntimePendingState(): void {
  openTabsCache = null;
  panelAuthCache = null;
}

async function syncConsentState(): Promise<void> {
  const ok = await isConsented();
  await setConsentBadge(ok);
  if (ok) {
    await ensureChromeAiDefaultOnce();
    await runOneTimeLegacyUpgrade();
    await loadSettings();
  }
}

void syncConsentState();

chrome.storage?.onChanged?.addListener((changes, areaName) => {
  if (areaName !== 'local' || !(CONSENT_KEY in changes)) return;
  void syncConsentState();
});

chrome.runtime.onInstalled.addListener(() => {
  void syncConsentState();
  // inject content.js into already-open web tabs so toggle-window works
  // immediately after installing or reloading without forcing a page refresh.
  void chrome.tabs
    .query({ url: ['http://*/*', 'https://*/*'] })
    .then((tabs) => Promise.all(tabs.map((tab) => ensureTopFrameInjected(tab))))
    .catch(() => {});
});

chrome.action.onClicked.addListener((tab) => {
  void toggleWindow(tab);
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (command !== 'toggle-window') return;
  if (!dedupeAction('toggleWindow')) return;
  void toggleWindow(tab);
});

const UNCONSENTED_MESSAGE_TYPES = new Set<string>([
  'content-ready',
  'register-panel-mount',
  'panel-ready',
  'window-state',
  'close-window',
  'shortcut-triggered',
  'withdraw-consent',
  'erase-everything',
]);

chrome.runtime.onMessage.addListener((rawMessage: unknown, sender, sendResponse) => {
  if (!isOwnExtension(sender)) return false;
  if (!rawMessage || typeof rawMessage !== 'object') return false;
  const message = rawMessage as RuntimeMessage;
  if (typeof message.type !== 'string') return false;

  if (!UNCONSENTED_MESSAGE_TYPES.has(message.type)) {
    void (async () => {
      if (!(await isConsented())) {
        sendResponse({ ok: false, error: 'consent required.' } satisfies AckReply);
        return;
      }
      dispatchRuntimeMessage(message, sender, sendResponse);
    })();
    return true;
  }

  return dispatchRuntimeMessage(message, sender, sendResponse);
});

function dispatchRuntimeMessage(
  message: RuntimeMessage,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void,
): boolean {
  switch (message.type) {
    case 'content-ready': {
      void (async () => {
        if (!isTopFrameContentSender(sender)) {
          sendResponse({ ok: false, open: false } satisfies ContentReadyReply);
          return;
        }
        const tabId = sender.tab!.id!;
        getTabFrameState(tabId).topInjectedAt = Date.now();
        const open = await isOpenForTab(tabId);
        sendResponse({ ok: true, open } satisfies ContentReadyReply);
      })();
      return true;
    }

    case 'register-panel-mount': {
      void (async () => {
        if (!isTopFrameContentSender(sender) || !isValidMountNonce(message.nonce)) {
          sendResponse({ ok: false, error: 'unauthorized panel mount.' } satisfies AckReply);
          return;
        }
        const key = String(sender.tab!.id!);
        const registeredAt = Date.now();
        await withPanelAuthLock(async () => {
          const auth = await loadPanelAuth();
          auth.nonces[key] = { nonce: message.nonce, at: registeredAt };
          delete auth.verified[key];
          await savePanelAuth(auth);
        });
        sendResponse({ ok: true } satisfies AckReply);
      })();
      return true;
    }

    case 'panel-ready': {
      void (async () => {
        if (!isExtensionPageSender(sender)) {
          sendResponse({ authorized: false } satisfies PanelReadyReply);
          return;
        }
        let authorized = false;
        if (isTopLevelExtensionPage(sender)) {
          authorized = true;
        } else if (
          sender.tab?.id !== undefined &&
          typeof sender.frameId === 'number' &&
          sender.frameId > 0
        ) {
          const key = String(sender.tab.id);
          const frameId = sender.frameId;
          authorized = await withPanelAuthLock(async () => {
            const auth = await loadPanelAuth();
            if (typeof message.mountNonce === 'string' && isValidMountNonce(message.mountNonce)) {
              if (auth.nonces[key]?.nonce === message.mountNonce) {
                delete auth.nonces[key];
                auth.verified[key] = { frameId, at: Date.now() };
                void savePanelAuth(auth);
                return true;
              }
              return auth.verified[key]?.frameId === frameId;
            }
            return auth.verified[key]?.frameId === frameId;
          });
        }
        if (!authorized) {
          sendResponse({ authorized: false } satisfies PanelReadyReply);
          return;
        }
        const tabId = sender.tab?.id;
        const tabIdProp = tabId !== undefined ? { tabId } : {};
        if (!(await isConsented())) {
          sendResponse({
            authorized: true,
            ...tabIdProp,
            session: null,
            buildId: BUILD_ID,
          } satisfies PanelReadyReply);
          return;
        }
        const sessionKey = tabSessionStorageKey(tabId);
        const stored = await chrome.storage.session
          .get(sessionKey)
          .catch(() => ({} as Record<string, unknown>));
        sendResponse({
          authorized: true,
          ...tabIdProp,
          session: stored[sessionKey] ?? null,
          buildId: BUILD_ID,
        } satisfies PanelReadyReply);
      })();
      return true;
    }

    case 'page-status': {
      void (async () => {
        if (!(await isAuthorizedPanelSender(sender))) {
          sendResponse({ ok: false, error: 'unauthorized sender.' } satisfies PageStatusReply);
          return;
        }
        const tab = await resolveTargetTab(sender);
        if (!tab?.id) {
          sendResponse({ ok: false, error: 'no active tab.' } satisfies PageStatusReply);
          return;
        }
        const settings = await loadSettings();
        const decision = evaluatePageSafety({
          url: tab.url,
          title: tab.title,
          blockedDomains: settings.blockedDomains,
        });
        sendResponse({
          ok: true,
          url: tab.url ?? '',
          title: tab.title ?? '',
          decision,
        } satisfies PageStatusReply);
      })();
      return true;
    }

    case 'get-host-font': {
      void readHostFontBase64().then((reply) => sendResponse(reply));
      return true;
    }

    case 'read-tab-context': {
      void (async () => {
        if (!(await isAuthorizedPanelSender(sender))) {
          sendResponse({ ok: false, error: 'unauthorized sender.' } satisfies TabContextReply);
          return;
        }
        try {
          const targetTab = await resolveTargetTab(sender);
          if (!targetTab?.id || !isInjectable(targetTab.url)) {
            sendResponse({
              ok: false,
              error: 'selected tab cannot be read by an extension.',
            } satisfies TabContextReply);
            return;
          }
          const settings = await loadSettings();
          const tabGuard = evaluatePageSafety({
            url: targetTab.url,
            title: targetTab.title,
            blockedDomains: settings.blockedDomains,
          });
          if (!tabGuard.allowed || !tabGuard.allowCapture) {
            sendResponse({
              ok: false,
              error: tabGuard.reason ?? 'selected tab is protected and cannot be read.',
              ...(tabGuard.blockedCategory ? { blockedCategory: tabGuard.blockedCategory } : {}),
            } satisfies TabContextReply);
            return;
          }
          await ensureTopFrameInjected(targetTab);
          let reply = (await tellFrame(
            targetTab.id,
            0,
            { type: 'read-page-context' },
            2500,
          )) as PageContextReply | null;
          if (!reply) {
            getTabFrameState(targetTab.id).topInjectedAt = 0;
            await ensureTopFrameInjected(targetTab);
            reply = (await tellFrame(
              targetTab.id,
              0,
              { type: 'read-page-context' },
              2500,
            )) as PageContextReply | null;
          }
          if (!reply?.ok) {
            sendResponse({
              ok: false,
              error: reply?.error ?? 'could not read tab content.',
            } satisfies TabContextReply);
            return;
          }
          const contentGuard = evaluatePageSafety({
            url: reply.url || targetTab.url,
            title: reply.title || targetTab.title,
            pageText: reply.text,
            blockedDomains: settings.blockedDomains,
          });
          if (!contentGuard.allowed || !contentGuard.allowCapture) {
            sendResponse({
              ok: false,
              error: contentGuard.reason ?? 'selected tab is protected and cannot be read.',
              ...(contentGuard.blockedCategory ? { blockedCategory: contentGuard.blockedCategory } : {}),
            } satisfies TabContextReply);
            return;
          }
          sendResponse({
            ok: true,
            tab: {
              tabId: targetTab.id,
              title: reply.title || targetTab.title || targetTab.url || 'tab',
              url: reply.url || targetTab.url || '',
              text: reply.text,
            },
          } satisfies TabContextReply);
        } catch (error) {
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : 'could not read tab content.',
          } satisfies TabContextReply);
        }
      })();
      return true;
    }

    case 'shortcut-triggered': {
      void (async () => {
        if (message.action !== 'toggleWindow') {
          sendResponse({ ok: false, error: 'unknown shortcut.' } satisfies AckReply);
          return;
        }
        const allowed = isTopFrameContentSender(sender) || (await isAuthorizedPanelSender(sender));
        if (!allowed) {
          sendResponse({ ok: false, error: 'unauthorized sender.' } satisfies AckReply);
          return;
        }
        if (!dedupeAction('toggleWindow')) {
          sendResponse({ ok: true } satisfies AckReply);
          return;
        }
        const target = sender.tab?.id !== undefined ? sender.tab : await activeTab();
        if (!(await isConsented())) {
          await openWindow(target);
        } else {
          await toggleWindow(target);
        }
        sendResponse({ ok: true } satisfies AckReply);
      })();
      return true;
    }

    case 'open-chrome-shortcuts': {
      void (async () => {
        if (!(await isAuthorizedPanelSender(sender))) {
          sendResponse({ ok: false, error: 'unauthorized sender.' } satisfies AckReply);
          return;
        }
        void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }).catch(() => {});
        sendResponse({ ok: true } satisfies AckReply);
      })();
      return true;
    }

    case 'close-window': {
      void (async () => {
        const allowed = isTopFrameContentSender(sender) || (await isAuthorizedPanelSender(sender));
        if (!allowed) {
          sendResponse({ ok: false, error: 'unauthorized sender.' } satisfies AckReply);
          return;
        }
        await closeWindow(sender.tab?.id);
        sendResponse({ ok: true } satisfies AckReply);
      })();
      return true;
    }

    case 'withdraw-consent': {
      void (async () => {
        if (!(await isAuthorizedPanelSender(sender))) {
          sendResponse({ ok: false, error: 'unauthorized sender.' } satisfies AckReply);
          return;
        }
        clearRuntimePendingState();
        await revokeConsent();
        await chrome.storage.session.clear().catch(() => {});
        await syncConsentState();
        sendResponse({ ok: true } satisfies AckReply);
      })();
      return true;
    }

    case 'erase-everything': {
      void (async () => {
        if (!(await isAuthorizedPanelSender(sender))) {
          sendResponse({ ok: false, error: 'unauthorized sender.' } satisfies AckReply);
          return;
        }
        clearRuntimePendingState();
        await chrome.storage.local.clear().catch(() => {});
        await chrome.storage.session.clear().catch(() => {});
        await syncConsentState();
        sendResponse({ ok: true } satisfies AckReply);
      })();
      return true;
    }

    case 'window-state': {
      if (!isTopFrameContentSender(sender) || typeof message.open !== 'boolean') {
        sendResponse({ ok: false, error: 'unauthorized window state.' } satisfies AckReply);
        return false;
      }
      recentActions.set('toggleWindow', Date.now());
      void setOpenForTab(sender.tab!.id!, message.open);
      sendResponse({ ok: true } satisfies AckReply);
      return false;
    }

    default:
      return false;
  }
}

// keep the window open across reloads and navigations within the same tab,
// without disturbing unrelated tabs.

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === 'loading') {
    const state = tabFrames.get(tabId);
    if (state) state.topInjectedAt = 0;
    return;
  }
  if (info.status !== 'complete') return;
  void (async () => {
    if (await isOpenForTab(tabId)) {
      await showIn(tab);
    }
  })();
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void (async () => {
    if (!(await isOpenForTab(tabId))) return;
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (tab) await showIn(tab);
  })();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  tabFrames.delete(tabId);
  void clearPanelAuthForTab(tabId);
  void setOpenForTab(tabId, false);
  void clearTabSession(tabId);
});
