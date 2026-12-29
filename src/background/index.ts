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
  mergeFrameSnapshots,
  splitPlanByFrameForSuggestions,
  splitPlanByFrameRuns,
  type FrameFieldRoute,
  type FrameSnapshotEntry,
} from '~/shared/frame-merge';
import type {
  AutofillActionOutcome,
  AutofillPlan,
  AutofillScope,
  AutofillVerification,
  DomSnapshot,
} from '~/shared/autofill';
import {
  clearPendingRemember,
  clearShownRemember,
  clearTabFilledValues,
  coercePendingRemember,
  detectPersonScope,
  ignoreSiteForRemember,
  loadMemory,
  loadPendingRemember,
  loadShownRemember,
  loadTabFilledValues,
  looksLikeSensitiveValue,
  mergePendingRemember,
  mergeTabFilledValues,
  questionKeyForLabel,
  recordTabFilledValues,
  runOneTimeLegacyUpgrade,
  saveMemory,
  savePendingRemember,
  saveShownRemember,
  setSitePreferredAnswer,
  slotCategoryForKey,
  topLevelDomain,
  transitionPendingRemember,
  upsertMemoryAnswer,
  type FilledValueRecord,
} from '~/shared/memory';
import { CONSENT_KEY, isConsented, revokeConsent } from '~/shared/consent';
import {
  EMPTY_PENDING,
  isInjectable,
  isValidAutofillScope,
  isValidCircleRect,
  isValidMountNonce,
  isValidShortcutAction,
  queuePending,
  type AckReply,
  type ActiveFieldReply,
  type AutofillResult,
  type CaptureReply,
  type ContentReadyReply,
  type FilledValuesReply,
  type LocalFilledValuesReply,
  type PageContextReply,
  type PageStatusReply,
  type FieldCountReply,
  type PanelReadyReply,
  type Pending,
  type Quote,
  type RuntimeMessage,
  type SnapshotReply,
  type TabContextReply,
  type TabsListReply,
  type TabSummary,
  type TopDomainReply,
  type TriggeredShortcutAction,
  type UiCommand,
  type UndoResult,
} from '~/shared/protocol';
import {
  coerceSettings,
  DEFAULT_OVERLAY_OPACITY,
  loadSettings,
  saveSettings,
  SETTINGS_KEY,
} from '~/shared/settings';
import { evaluatePageSafety } from '~/shared/site-guard';
import { clearTabSession, tabSessionStorageKey } from '~/shared/tab-session';
import { BUILD_ID } from '~/shared/build-id';
import type {
  CardFieldCheckReply,
  CatActionCheckReply,
  HostFontReply,
} from '~/shared/protocol';
import { proxyChromeAiViaPanel } from './chrome-ai-proxy';
import { abortActiveAutofillRuns, runHeadlessAutofill } from './headless-autofill';
import hostFontUrl from '@fontsource-variable/host-grotesk/files/host-grotesk-latin-wght-normal.woff2?url';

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

const catActionInFlight = new Map<number, boolean>();
const catActionCooldownUntil = new Map<number, number>();

const OPEN_TABS_KEY = 'open-tabs';
const PENDING_KEY = 'pending-work';
const PANEL_AUTH_KEY = 'panel-auth';
const MENU_ID = 'tabwhisker-ask-about-selection';
const AUTOFILL_PAGE_MENU_ID = 'tabwhisker-autofill-full-page';
const MAX_TRACKED_FRAMES = 32;
const MAX_PANEL_AUTH_ENTRIES = 64;
const MAX_OPEN_TABS = 64;
const PENDING_CIRCLE_TTL_MS = 30_000;
let pendingCircle: {
  payload: Extract<RuntimeMessage, { type: 'circle-captured' }>;
  at: number;
} | null = null;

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

function isValidPlanPayload(plan: unknown): plan is AutofillPlan {
  if (typeof plan !== 'object' || plan === null) return false;
  const candidate = plan as Partial<AutofillPlan>;
  return (
    typeof candidate.snapshotId === 'string' &&
    candidate.snapshotId.length > 0 &&
    candidate.snapshotId.length <= 120 &&
    Array.isArray(candidate.actions) &&
    candidate.actions.length <= 120
  );
}

/** long enough for the page to composite one frame with the window hidden. */
const PAINT_DELAY_MS = 40;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------- open state

const REMEMBER_GRACE_MS = 450;
const pendingRememberGraceTimers = new Map<number, ReturnType<typeof setTimeout>>();
let pendingRememberLock: Promise<unknown> = Promise.resolve();

function withPendingRememberLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = pendingRememberLock.then(fn, fn);
  pendingRememberLock = next.catch(() => {});
  return next;
}

function clearGraceTimer(tabId: number): void {
  const timer = pendingRememberGraceTimers.get(tabId);
  if (timer !== undefined) {
    clearTimeout(timer);
    pendingRememberGraceTimers.delete(tabId);
  }
}

async function showRememberBubbleForTab(
  tabId: number,
  state: NonNullable<ReturnType<typeof coercePendingRemember>>,
): Promise<void> {
  await saveShownRemember(tabId, state);
  void tellFrame(tabId, 0, { type: 'show-remember-bubble', state });
}

function scheduleGraceExpiry(tabId: number): void {
  clearGraceTimer(tabId);
  const timer = setTimeout(() => {
    pendingRememberGraceTimers.delete(tabId);
    void withPendingRememberLock(async () => {
      const latest = await loadPendingRemember(tabId);
      const outcome = transitionPendingRemember(latest, 'grace-expired');
      if (outcome.action === 'clear' || !outcome.nextState) {
        await clearPendingRemember(tabId);
      } else if (outcome.action === 'show-bubble') {
        await savePendingRemember(tabId, outcome.nextState);
        const tab = await chrome.tabs.get(tabId).catch(() => null);
        if (tab && (await ensureTopFrameInjected(tab))) {
          await showRememberBubbleForTab(tabId, outcome.nextState);
        }
      }
    });
  }, REMEMBER_GRACE_MS);
  pendingRememberGraceTimers.set(tabId, timer);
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

let pendingLock: Promise<unknown> = Promise.resolve();

function withPendingLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = pendingLock.then(fn, fn);
  pendingLock = next.catch(() => {});
  return next;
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
  if (!(await isConsented())) return;
  let queued = false;
  await withPendingLock(async () => {
    if (!(await isConsented())) return;
    const next = queuePending(await readPending(), addition);
    await chrome.storage.session.set({ [PENDING_KEY]: next });
    queued = true;
  });
  if (!queued) return;
  // no receiver yet is the normal case here, not an error.
  chrome.runtime.sendMessage({ type: 'ui-poke' } satisfies RuntimeMessage).catch(() => {});
}

// ------------------------------------------------------------------- plumbing

interface TabFrameState {
  frameIds: Set<number>;
  topInjectedAt: number;
  lastInjectedAt: number;
  /** merged snapshotId -> (globalIndex -> owning frame + local index). */
  snapshotRoutes: Map<string, Map<number, FrameFieldRoute>>;
  /** recent DomSnapshots kept in memory so applied memory fills can classify field categories. */
  snapshots: Map<string, DomSnapshot>;
  /** most recent suggestion plan sent to this tab. */
  lastSuggestedPlan?: AutofillPlan;
  lastSuggestedSource?: 'memory' | 'ai';
  /** raw per-frame snapshotId -> owning frameId (for remainingPlan after Tab accept). */
  frameSnapshotOwners: Map<string, number>;
  /** frames currently displaying suggestion overlays. */
  suggestionFrames: Set<number>;
  /** merged applyId -> per-frame applyIds for multi-frame undo. */
  undoBatches: Map<string, { frameId: number; frameApplyId: string }[]>;
  lastUndoKey?: string;
}

const MAX_SNAPSHOT_ROUTES = 4;
const MAX_UNDO_BATCHES = 5;
const tabFrames = new Map<number, TabFrameState>();
let mergedSnapshotCounter = 0;
let mergedApplyCounter = 0;

function getTabFrameState(tabId: number): TabFrameState {
  let state = tabFrames.get(tabId);
  if (!state) {
    state = {
      frameIds: new Set([0]),
      topInjectedAt: 0,
      lastInjectedAt: 0,
      snapshotRoutes: new Map(),
      snapshots: new Map(),
      frameSnapshotOwners: new Map(),
      suggestionFrames: new Set(),
      undoBatches: new Map(),
    };
    tabFrames.set(tabId, state);
  }
  return state;
}

function recordAppliedValuesForSession(
  tabId: number,
  state: TabFrameState,
  plan: AutofillPlan | undefined,
  result: AutofillResult,
  source: 'memory' | 'ai' | undefined,
): void {
  if (!plan || result.appliedCount <= 0 || !source) return;
  const appliedSet = new Set(
    result.outcomes
      .filter((o) => o.status === 'applied')
      .map((o) => o.index),
  );
  const appliedActions = plan.actions.filter((a) => a.op === 'fill' && appliedSet.has(a.index));
  if (!appliedActions.length) return;
  if (source === 'ai') {
    const aiVals = appliedActions
      .map((a) => (a.value ?? '').trim())
      .filter(Boolean);
    if (aiVals.length > 0) void recordTabFilledValues(tabId, { ai: aiVals });
    return;
  }
  const snapshot = state.snapshots.get(plan.snapshotId);
  const fieldsByIndex = new Map((snapshot?.fields ?? []).map((f) => [f.index, f]));
  const memoryRecs: FilledValueRecord[] = [];
  for (const action of appliedActions) {
    const val = (action.value ?? '').trim();
    if (!val) continue;
    const field = fieldsByIndex.get(action.index);
    const label = field?.label ?? action.label ?? '';
    const scope = detectPersonScope(label, field?.section, field?.group);
    const qKey = questionKeyForLabel(label, scope) ?? `${scope}:other`;
    memoryRecs.push({ value: val, category: slotCategoryForKey(qKey, val) });
  }
  if (memoryRecs.length > 0) void recordTabFilledValues(tabId, { memory: memoryRecs });
}

function recordTabFrameIds(tabId: number, ids: number[]): void {
  const state = getTabFrameState(tabId);
  state.frameIds.add(0);
  for (const id of ids) {
    if (state.frameIds.size >= MAX_TRACKED_FRAMES) break;
    if (typeof id === 'number' && Number.isInteger(id) && id >= 0) {
      state.frameIds.add(id);
    }
  }
}

async function activeTab(): Promise<chrome.tabs.Tab | null> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab ?? null;
}

const FRAME_INJECT_TIMEOUT_MS = 450;
const SUBFRAME_MESSAGE_TIMEOUT_MS = 900;
const FRAME_REUSE_TTL_MS = 15_000;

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

/**
 * injects content.js into the top frame first (instant, never blocked by slow
 * third-party ad iframes), then discovers accessible subframes with a timeout.
 */
async function injectAllFrames(tabId: number): Promise<number[]> {
  let topReady = false;
  try {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      files: ['content.js'],
    });
    topReady = true;
  } catch {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
      topReady = true;
    } catch {
      return [];
    }
  }

  const state = getTabFrameState(tabId);
  const liveIds = new Set<number>([0]);

  const allResults = await withTimeout(
    chrome.scripting
      .executeScript({
        target: { tabId, allFrames: true },
        files: ['content.js'],
      })
      .catch(() => null),
    FRAME_INJECT_TIMEOUT_MS,
    null,
  );

  if (Array.isArray(allResults)) {
    for (const entry of allResults) {
      if (typeof entry.frameId === 'number' && entry.frameId >= 0) {
        liveIds.add(entry.frameId);
      }
    }
  }

  // retain any opaque/srcdoc subframes that self-announced via frame-alive.
  for (const knownId of state.frameIds) {
    if (knownId > 0) liveIds.add(knownId);
  }

  state.frameIds = liveIds;
  const now = Date.now();
  state.topInjectedAt = now;
  state.lastInjectedAt = now;
  return topReady ? [...liveIds] : [];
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
  state.frameIds.add(0);
  return true;
}

async function ensureInjected(tab: chrome.tabs.Tab): Promise<boolean> {
  if (tab.id === undefined || !isInjectable(tab.url)) return false;
  const state = getTabFrameState(tab.id);
  if (
    state.lastInjectedAt > 0 &&
    Date.now() - state.lastInjectedAt < FRAME_REUSE_TTL_MS &&
    state.frameIds.size > 0
  ) {
    return true;
  }
  const ids = await injectAllFrames(tab.id);
  return ids.length > 0;
}

async function snapshotTabFrames(
  tabId: number,
  scope: AutofillScope = 'viewport',
): Promise<SnapshotReply> {
  const existingState = getTabFrameState(tabId);
  const recentlyInjected =
    existingState.lastInjectedAt > 0 &&
    Date.now() - existingState.lastInjectedAt < FRAME_REUSE_TTL_MS &&
    existingState.frameIds.size > 0;
  const discovered = recentlyInjected ? [...existingState.frameIds] : await injectAllFrames(tabId);
  const frameIds = discovered.length ? discovered : [0];

  const queryFrame = async (frameId: number): Promise<FrameSnapshotEntry | null> => {
    const reply = (await tellFrame(
      tabId,
      frameId,
      { type: 'snapshot-page', scope },
      frameId === 0 ? 2500 : SUBFRAME_MESSAGE_TIMEOUT_MS,
    )) as SnapshotReply | null;
    if (reply?.ok && reply.recentMemoryFills?.length) {
      await recordTabFilledValues(tabId, { memory: reply.recentMemoryFills });
    }
    return reply?.ok ? { frameId, snapshot: reply.snapshot } : null;
  };

  let replies = await Promise.all(frameIds.map(queryFrame));
  let valid = replies.filter((entry): entry is FrameSnapshotEntry => entry !== null);

  // if the top frame did not reply (e.g. mid-navigation or freshly reloaded
  // extension), force re-injection once before giving up.
  if (!valid.some((entry) => entry.frameId === 0)) {
    existingState.topInjectedAt = 0;
    existingState.lastInjectedAt = 0;
    const reinjected = await injectAllFrames(tabId);
    await delay(50);
    const retryFrames = reinjected.length ? reinjected : [0];
    const retryReplies = await Promise.all(retryFrames.map(queryFrame));
    valid = retryReplies.filter((entry): entry is FrameSnapshotEntry => entry !== null);
  }

  // prune unresponsive subframe IDs so future snapshots stay fast.
  const state = getTabFrameState(tabId);
  const aliveSet = new Set<number>([0, ...valid.map((entry) => entry.frameId)]);
  state.frameIds = aliveSet;

  if (!valid.length) {
    return { ok: false, error: 'could not inspect page — refresh this tab and try again.' };
  }

  const mergedId = `tab-snap-${Date.now().toString(36)}-${(mergedSnapshotCounter += 1)}`;
  const merged = mergeFrameSnapshots(valid, mergedId, scope);
  if (!merged) {
    return { ok: false, error: 'could not inspect page fields.' };
  }

  state.snapshotRoutes.set(merged.snapshot.snapshotId, merged.routes);
  state.snapshots.set(merged.snapshot.snapshotId, merged.snapshot);
  while (state.snapshotRoutes.size > MAX_SNAPSHOT_ROUTES) {
    const oldest = state.snapshotRoutes.keys().next().value;
    if (oldest) state.snapshotRoutes.delete(oldest);
    else break;
  }
  while (state.snapshots.size > MAX_SNAPSHOT_ROUTES) {
    const oldest = state.snapshots.keys().next().value;
    if (oldest) state.snapshots.delete(oldest);
    else break;
  }
  for (const entry of valid) {
    state.frameSnapshotOwners.set(entry.snapshot.snapshotId, entry.frameId);
  }
  while (state.frameSnapshotOwners.size > MAX_SNAPSHOT_ROUTES * 16) {
    const oldest = state.frameSnapshotOwners.keys().next().value;
    if (oldest) state.frameSnapshotOwners.delete(oldest);
    else break;
  }

  return { ok: true, snapshot: merged.snapshot };
}

async function routeSetSuggestions(
  tabId: number,
  message: Extract<RuntimeMessage, { type: 'set-suggestions' }>,
): Promise<AckReply> {
  const state = getTabFrameState(tabId);
  state.lastSuggestedPlan = message.plan;
  state.lastSuggestedSource = message.source;
  const routes = state.snapshotRoutes.get(message.plan.snapshotId);
  const ownerFrame = state.frameSnapshotOwners.get(message.plan.snapshotId);

  const byFrame = new Map<number, typeof message.plan>();
  if (routes) {
    for (const [frameId, framePlan] of splitPlanByFrameForSuggestions(message.plan, routes)) {
      byFrame.set(frameId, framePlan);
    }
  } else {
    byFrame.set(ownerFrame ?? 0, message.plan);
  }

  // clear any frames that previously held suggestions but are no longer targeted.
  const staleFrames = [...state.suggestionFrames].filter((id) => !byFrame.has(id));
  await Promise.all(staleFrames.map((frameId) => tellFrame(tabId, frameId, { type: 'clear-suggestions' })));
  state.suggestionFrames.clear();

  let focusedSent = false;
  await Promise.all(
    [...byFrame.entries()].map(async ([frameId, framePlan]) => {
      state.suggestionFrames.add(frameId);
      const shouldFocus = message.focusFirst === true && !focusedSent;
      if (shouldFocus) focusedSent = true;
      await tellFrame(tabId, frameId, {
        type: 'set-suggestions',
        plan: framePlan,
        style: message.style,
        focusFirst: shouldFocus,
        ...(message.source ? { source: message.source } : {}),
      });
    }),
  );

  // if suggestions live only in subframe(s), arm top-frame Tab/Esc forwarding.
  const remoteOnly = state.suggestionFrames.size > 0 && !state.suggestionFrames.has(0);
  await tellFrame(tabId, 0, {
    type: 'set-remote-suggestions',
    active: remoteOnly,
    style: message.style,
  });

  return { ok: true };
}

async function routeClearSuggestions(tabId: number): Promise<AckReply> {
  const state = getTabFrameState(tabId);
  const targets = new Set<number>([0, ...state.suggestionFrames]);
  state.suggestionFrames.clear();
  await Promise.all([
    ...[...targets].map((frameId) => tellFrame(tabId, frameId, { type: 'clear-suggestions' })),
    tellFrame(tabId, 0, { type: 'set-remote-suggestions', active: false }),
  ]);
  return { ok: true };
}

async function routeApplyAutofill(
  tabId: number,
  message: Extract<RuntimeMessage, { type: 'apply-autofill' }>,
): Promise<AutofillResult> {
  const state = getTabFrameState(tabId);
  await routeClearSuggestions(tabId);

  const routes = state.snapshotRoutes.get(message.plan.snapshotId);
  const directOwner = state.frameSnapshotOwners.get(message.plan.snapshotId);

  // direct single-frame snapshot (e.g. single-frame page or remainingPlan from Tab accept).
  if (!routes) {
    const frameId = directOwner ?? 0;
    const reply = (await tellFrame(tabId, frameId, message)) as AutofillResult | null;
    if (!reply) {
      return {
        ok: false,
        appliedCount: 0,
        totalCount: message.plan.actions.length,
        outcomes: [],
        error: 'page script unavailable.',
      };
    }
    if (reply.applyId) {
      state.undoBatches.set(reply.applyId, [{ frameId, frameApplyId: reply.applyId }]);
      state.lastUndoKey = reply.applyId;
      while (state.undoBatches.size > MAX_UNDO_BATCHES) {
        const oldest = state.undoBatches.keys().next().value;
        if (oldest) state.undoBatches.delete(oldest);
        else break;
      }
    }
    recordAppliedValuesForSession(tabId, state, message.plan, reply, message.source);
    return reply;
  }

  const { runs, unroutedIndices } = splitPlanByFrameRuns(message.plan, routes);
  const outcomes: AutofillActionOutcome[] = [];
  const undoEntries: { frameId: number; frameApplyId: string }[] = [];
  const mergedValidationErrors: string[] = [];
  const mergedUnlockedLabels: string[] = [];
  let mergedUnlockedFields = 0;
  let appliedCount = 0;

  for (const idx of unroutedIndices) {
    const action = message.plan.actions.find((a) => a.index === idx);
    outcomes.push({
      index: idx,
      op: action?.op ?? 'fill',
      status: 'stale',
      detail: 'element frame no longer available',
    });
  }

  for (const run of runs) {
    const reply = (await tellFrame(tabId, run.frameId, {
      type: 'apply-autofill',
      plan: run.plan,
      ...(message.source ? { source: message.source } : {}),
    })) as AutofillResult | null;

    if (!reply) {
      run.plan.actions.forEach((act, offset) => {
        outcomes.push({
          index: run.globalIndices[offset] ?? act.index,
          op: act.op,
          status: 'stale',
          detail: 'frame script unavailable',
        });
      });
      continue;
    }

    appliedCount += reply.appliedCount;
    if (reply.applyId) {
      undoEntries.push({ frameId: run.frameId, frameApplyId: reply.applyId });
    }
    reply.outcomes.forEach((outcome, offset) => {
      outcomes.push({
        ...outcome,
        index: run.globalIndices[offset] ?? outcome.index,
      });
    });
    if (reply.verification) {
      for (const err of reply.verification.validationErrors ?? []) {
        if (mergedValidationErrors.length < 4 && !mergedValidationErrors.includes(err)) {
          mergedValidationErrors.push(err);
        }
      }
      mergedUnlockedFields += reply.verification.unlockedFields ?? 0;
      for (const lbl of reply.verification.unlockedLabels ?? []) {
        if (mergedUnlockedLabels.length < 4 && !mergedUnlockedLabels.includes(lbl)) {
          mergedUnlockedLabels.push(lbl);
        }
      }
    }
  }

  let applyId: string | undefined;
  if (undoEntries.length > 0) {
    applyId = `tab-apply-${Date.now().toString(36)}-${(mergedApplyCounter += 1)}`;
    state.undoBatches.set(applyId, undoEntries);
    state.lastUndoKey = applyId;
    while (state.undoBatches.size > MAX_UNDO_BATCHES) {
      const oldest = state.undoBatches.keys().next().value;
      if (oldest) state.undoBatches.delete(oldest);
      else break;
    }
  }

  const verification: AutofillVerification | undefined =
    mergedValidationErrors.length > 0 || mergedUnlockedFields > 0
      ? {
          ...(mergedValidationErrors.length > 0 ? { validationErrors: mergedValidationErrors } : {}),
          ...(mergedUnlockedFields > 0 ? { unlockedFields: mergedUnlockedFields } : {}),
          ...(mergedUnlockedLabels.length > 0 ? { unlockedLabels: mergedUnlockedLabels } : {}),
        }
      : undefined;

  const finalResult: AutofillResult = {
    ok: appliedCount > 0 || message.plan.actions.length === 0,
    ...(applyId ? { applyId } : {}),
    appliedCount,
    totalCount: message.plan.actions.length,
    outcomes,
    ...(verification ? { verification } : {}),
  };
  recordAppliedValuesForSession(tabId, state, message.plan, finalResult, message.source);
  return finalResult;
}

async function routeUndoAutofill(tabId: number, applyId?: string): Promise<UndoResult> {
  const state = getTabFrameState(tabId);
  const key = applyId ?? state.lastUndoKey;
  const batch = key ? state.undoBatches.get(key) : undefined;

  if (!batch || !batch.length) {
    const fallback = (await tellFrame(tabId, 0, {
      type: 'undo-autofill',
      ...(applyId ? { applyId } : {}),
    })) as UndoResult | null;
    return fallback ?? { ok: false, restoredCount: 0, error: 'nothing to undo.' };
  }

  if (key) {
    state.undoBatches.delete(key);
    const remainingKeys = [...state.undoBatches.keys()];
    state.lastUndoKey = remainingKeys[remainingKeys.length - 1];
  }

  let restoredCount = 0;
  for (let i = batch.length - 1; i >= 0; i -= 1) {
    const entry = batch[i]!;
    const reply = (await tellFrame(tabId, entry.frameId, {
      type: 'undo-autofill',
      applyId: entry.frameApplyId,
    })) as UndoResult | null;
    if (reply?.ok) restoredCount += reply.restoredCount;
  }

  return restoredCount > 0
    ? { ok: true, restoredCount }
    : { ok: false, restoredCount: 0, error: 'nothing to undo.' };
}

async function routeActiveField(
  tabId: number,
  message: Extract<RuntimeMessage, { type: 'read-active-field' | 'replace-active-field' }>,
): Promise<ActiveFieldReply | AckReply> {
  const state = getTabFrameState(tabId);
  const frameIds = [0, ...[...state.frameIds].filter((id) => id !== 0)];
  let lastReply: ActiveFieldReply | AckReply | null = null;
  for (const frameId of frameIds) {
    const reply = (await tellFrame(tabId, frameId, message)) as ActiveFieldReply | AckReply | null;
    if (reply?.ok) return reply;
    if (reply && !lastReply) lastReply = reply;
  }
  return (
    lastReply ?? {
      ok: false,
      error: 'click inside a text field on the page first.',
    }
  );
}

/** routes tab-level messages cleanly to the top frame or across subframes as needed. */
async function tell(tabId: number, message: RuntimeMessage): Promise<unknown> {
  switch (message.type) {
    case 'snapshot-page':
      return snapshotTabFrames(tabId, message.scope ?? 'viewport');
    case 'set-suggestions':
      return routeSetSuggestions(tabId, message);
    case 'clear-suggestions':
      return routeClearSuggestions(tabId);
    case 'update-suggestion-style': {
      const state = getTabFrameState(tabId);
      const targets = new Set<number>([0, ...state.suggestionFrames]);
      await Promise.all([...targets].map((frameId) => tellFrame(tabId, frameId, message)));
      return { ok: true } satisfies AckReply;
    }
    case 'conceal-for-capture':
    case 'reveal-after-capture': {
      const state = getTabFrameState(tabId);
      const targets = new Set<number>([0, ...state.suggestionFrames]);
      await Promise.all([...targets].map((frameId) => tellFrame(tabId, frameId, message)));
      return { ok: true } satisfies AckReply;
    }
    case 'apply-autofill':
      return routeApplyAutofill(tabId, message);
    case 'undo-autofill':
      return routeUndoAutofill(tabId, message.applyId);
    case 'read-active-field':
    case 'replace-active-field':
      return routeActiveField(tabId, message);
    default:
      return tellFrame(tabId, 0, message);
  }
}

async function showIn(tab: chrome.tabs.Tab): Promise<boolean> {
  if (tab.id === undefined || !isInjectable(tab.url)) return false;
  // content.js is already injected by the manifest on http(s) pages; ping it
  // directly first to avoid paying a redundant chrome.scripting.executeScript
  // round-trip every time the window opens after 15s idle.
  let reply = await tellFrame(tab.id, 0, { type: 'show-window' }, 350);
  if (reply !== null) {
    const state = getTabFrameState(tab.id);
    state.topInjectedAt = Date.now();
    state.frameIds.add(0);
    return true;
  }
  const state = getTabFrameState(tab.id);
  state.topInjectedAt = 0;
  if (!(await ensureTopFrameInjected(tab))) return false;
  reply = await tellFrame(tab.id, 0, { type: 'show-window' });
  return reply !== null;
}

/** opens the window in the target (or active) tab, remembering it for reloads and same-tab navigations. */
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
  await tell(id, { type: 'hide-window' });
}

async function toggleWindow(targetTab?: chrome.tabs.Tab | null): Promise<void> {
  const tab = targetTab?.id !== undefined ? targetTab : await activeTab();
  if (!tab?.id) return;
  if (await isOpenForTab(tab.id)) await closeWindow(tab.id);
  else await openWindow(tab);
}

/**
 * a shortcut that needs the ui. opening is unconditional: the window may be
 * flagged open and still be absent from this tab, and showing one that is
 * already there costs nothing.
 */
async function commandToUi(command: UiCommand, tab?: chrome.tabs.Tab | null): Promise<void> {
  await openWindow(tab);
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
  snapshotScope: AutofillScope = 'viewport',
): Promise<CaptureReply> {
  if (tab.id === undefined) return { ok: false, error: 'no tab to capture.' };
  if (!isInjectable(tab.url)) {
    return { ok: false, error: 'this page cannot be captured by an extension.' };
  }
  const settings = await loadSettings();
  const preSafety = evaluatePageSafety({
    url: tab.url,
    title: tab.title,
    blockedDomains: settings.blockedDomains,
  });
  if (!preSafety.allowCapture) {
    return { ok: false, error: preSafety.reason ?? 'protected page cannot be captured.' };
  }

  await tell(tab.id, { type: 'conceal-for-capture' });
  const concealedAt = Date.now();
  try {
    let snapshot = null;
    if (includeSnapshot) {
      const snapReply = (await tell(tab.id, {
        type: 'snapshot-page',
        scope: snapshotScope,
      })) as SnapshotReply | null;
      if (snapReply?.ok) {
        const postSafety = evaluatePageSafety({
          url: snapReply.snapshot.url || tab.url,
          title: snapReply.snapshot.title || tab.title,
          pageText: snapReply.snapshot.pageText,
          fields: snapReply.snapshot.fields,
          hasCaptchaFrame: snapReply.snapshot.hasCaptchaFrame,
          hasPasswordOnlyForm: snapReply.snapshot.hasPasswordOnlyForm,
          blockedDomains: settings.blockedDomains,
        });
        if (!postSafety.allowCapture) {
          return { ok: false, error: postSafety.reason ?? 'protected page cannot be captured.' };
        }
        snapshot = snapReply.snapshot;
      }
    }
    // overlap PAINT_DELAY_MS with snapshot-page while still guaranteeing at least
    // one composited frame after conceal-for-capture before screenshotting.
    const remainingPaint = PAINT_DELAY_MS - (Date.now() - concealedAt);
    if (remainingPaint > 0) await delay(remainingPaint);
    const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 90 });
    return { ok: true, dataUrl, snapshot };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'the capture failed.';
    return { ok: false, error: message.toLowerCase() };
  } finally {
    await tell(tab.id, { type: 'reveal-after-capture' });
  }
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

async function resolveInjectableTab(tab?: chrome.tabs.Tab | null): Promise<chrome.tabs.Tab | null> {
  if (tab?.id !== undefined) {
    if (isInjectable(tab.url)) return tab;
    const fresh = await chrome.tabs.get(tab.id).catch(() => null);
    if (fresh && isInjectable(fresh.url)) return fresh;
  }
  return activeTab();
}

async function triggerDirectAutofill(
  tab?: chrome.tabs.Tab | null,
  scope: AutofillScope = 'viewport',
): Promise<void> {
  const target = await resolveInjectableTab(tab);
  if (!target?.id) return;
  const targetTabId = target.id;
  await runHeadlessAutofill(
    target,
    {
      ensureInjected,
      tell,
      captureTab,
      openWindow,
      proxyChromeAi: (request, signal) =>
        proxyChromeAiViaPanel({
          tabId: targetTabId,
          request,
          signal,
          openWindow: (windowTab) => openWindow(windowTab),
        }),
    },
    scope,
  );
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
    overlayOpacity: DEFAULT_OVERLAY_OPACITY,
    accent: settings.accent,
    enabled: true,
  });
}

async function dispatchShortcutAction(
  action: TriggeredShortcutAction,
  tab?: chrome.tabs.Tab | null,
): Promise<void> {
  if (!dedupeAction(action)) return;
  if (!(await isConsented())) {
    if (action === 'toggleWindow') await toggleWindow(tab);
    else await openWindow(tab);
    return;
  }
  switch (action) {
    case 'toggleWindow':
      await toggleWindow(tab);
      break;
    case 'catAction': {
      const target = await resolveInjectableTab(tab);
      if (!target?.id) break;
      const tabId = target.id;
      const settings = await loadSettings();
      const guard = evaluatePageSafety({
        url: target.url,
        title: target.title,
        blockedDomains: settings.blockedDomains,
      });
      if (!guard.allowAutofill) {
        void tell(tabId, {
          type: 'autofill-status',
          text: guard.reason ?? 'protected site — autofill disabled here.',
          tone: 'bad',
          overlayOpacity: DEFAULT_OVERLAY_OPACITY,
          accent: settings.accent,
          enabled: true,
        });
        break;
      }

      const now = Date.now();
      const cooldownUntil = catActionCooldownUntil.get(tabId) ?? 0;
      if (catActionInFlight.get(tabId)) {
        catActionCooldownUntil.set(tabId, now + 400);
        break;
      }

      const state = getTabFrameState(tabId);
      // 1. Active suggestions win first (top frame or any iframe).
      if (state.suggestionFrames.size > 0) {
        let handledAny = false;
        const replies = await Promise.all(
          [...state.suggestionFrames].map(
            (frameId) =>
              tellFrame(
                tabId,
                frameId,
                { type: 'confirm-all-suggestions', fromKey: true },
                1500,
              ) as Promise<CatActionCheckReply | null>,
          ),
        );
        for (const r of replies) {
          if (r?.handled) handledAny = true;
          if (r?.blockedByCooldown) {
            catActionCooldownUntil.set(tabId, Date.now() + 400);
          }
        }
        if (handledAny) break;
        state.suggestionFrames.clear();
      }

      if (now < cooldownUntil) {
        catActionCooldownUntil.set(tabId, now + 400);
        break;
      }

      if (!(await ensureTopFrameInjected(target))) break;

      // 2. Cookie banner proposal or on-demand banner scan (even when catProactive is off or 10s ended).
      const checkReply = (await tellFrame(
        tabId,
        0,
        { type: 'cat-action-check', scanBanner: true },
        5000,
      )) as CatActionCheckReply | null;
      if (checkReply?.blockedByCooldown) {
        catActionCooldownUntil.set(tabId, Date.now() + 400);
        break;
      }
      if (checkReply?.handled) break;

      // 3. Otherwise show the army across the full page (never fills until second press).
      catActionInFlight.set(tabId, true);
      catActionCooldownUntil.set(tabId, Date.now() + 400);
      try {
        await triggerDirectAutofill(target, 'page');
      } finally {
        catActionInFlight.delete(tabId);
      }
      break;
    }
    case 'editSuggestion': {
      const target = await resolveInjectableTab(tab);
      if (!target?.id) break;
      const state = getTabFrameState(target.id);
      const frames = new Set<number>([0, ...state.suggestionFrames]);
      await Promise.all([...frames].map((frameId) => tellFrame(target.id!, frameId, { type: 'edit-suggestion' })));
      break;
    }
    case 'circleSelect': {
      const target = tab ?? (await activeTab());
      if (target?.id !== undefined) {
        const settings = await loadSettings();
        const guard = evaluatePageSafety({
          url: target.url,
          title: target.title,
          blockedDomains: settings.blockedDomains,
        });
        if (!guard.allowCapture) break;
        if (await ensureInjected(target)) {
          await tell(target.id, { type: 'start-circle-select', accent: settings.accent });
        }
      }
      break;
    }
    case 'capture':
      await commandToUi('capture', tab);
      break;
    case 'undoAutofill':
      await triggerDirectUndo(tab);
      break;
  }
}

// ------------------------------------------------------------------- wiring up

const CHROME_AI_DEFAULT_MIGRATION_KEY = 'migrated-chrome-ai-default-v1';

/**
 * One-time migration for existing installs upgraded from when Anthropic was the
 * default provider: sets the active provider to Chrome Built-in AI (`chrome-ai`
 * / Gemini Nano) once while preserving any saved API keys in `keys` so users
 * can switch back in Settings anytime.
 */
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

async function clearRuntimePendingState(): Promise<void> {
  abortActiveAutofillRuns();
  for (const timer of pendingRememberGraceTimers.values()) {
    clearTimeout(timer);
  }
  pendingRememberGraceTimers.clear();
  pendingCircle = null;
  openTabsCache = null;
  panelAuthCache = null;
  for (const state of tabFrames.values()) {
    state.snapshotRoutes.clear();
    state.snapshots.clear();
    state.lastSuggestedPlan = undefined;
    state.lastSuggestedSource = undefined;
    state.frameSnapshotOwners.clear();
    state.suggestionFrames.clear();
    state.undoBatches.clear();
    state.lastUndoKey = undefined;
  }
}

async function broadcastCleanupToOpenTabs(): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
    await Promise.all(
      tabs.map(async (tab) => {
        if (tab.id === undefined) return;
        await Promise.all([
          tellFrame(tab.id, 0, { type: 'hide-remember-bubble' }),
          routeClearSuggestions(tab.id),
          tellFrame(tab.id, 0, { type: 'clear-guidance' }),
          tellFrame(tab.id, 0, { type: 'cancel-circle-select' }),
        ]);
      }),
    );
  } catch {
    // ignore tab cleanup errors
  }
}

async function syncConsentState(): Promise<void> {
  const ok = await isConsented();
  await setConsentBadge(ok);
  if (ok) {
    await ensureChromeAiDefaultOnce();
    await runOneTimeLegacyUpgrade();
  }
}

void syncConsentState();

chrome.storage?.onChanged?.addListener((changes, areaName) => {
  if (areaName !== 'local' || !(CONSENT_KEY in changes)) return;
  void syncConsentState();
});

chrome.runtime.onInstalled.addListener(() => {
  void syncConsentState();
  const menuTitle = (key: string, fallback: string): string =>
    chrome.i18n?.getMessage?.(key) || fallback;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_ID,
      title: menuTitle('contextMenuAskSelection', 'ask tabwhisker about "%s"'),
      contexts: ['selection'],
    });
    chrome.contextMenus.create({
      id: AUTOFILL_PAGE_MENU_ID,
      title: menuTitle('contextMenuFillWholePage', 'fill whole page'),
      contexts: ['page', 'editable', 'frame'],
    });
  });

  // inject content.js into already-open web tabs so direct shortcuts work
  // immediately after installing or reloading without forcing a page refresh.
  void chrome.tabs
    .query({ url: ['http://*/*', 'https://*/*'] })
    .then((tabs) => Promise.all(tabs.map((tab) => ensureInjected(tab))))
    .catch(() => {});
});

chrome.action.onClicked.addListener((tab) => {
  void toggleWindow(tab);
});

chrome.commands.onCommand.addListener((command, tab) => {
  switch (command) {
    case 'toggle-window':
      void dispatchShortcutAction('toggleWindow', tab);
      break;
    case 'capture':
      void dispatchShortcutAction('capture', tab);
      break;
    case 'cat-action':
      void dispatchShortcutAction('catAction', tab);
      break;
    default:
      break;
  }
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  void (async () => {
    if (!(await isConsented())) {
      await openWindow(tab);
      return;
    }
    if (info.menuItemId === AUTOFILL_PAGE_MENU_ID) {
      await triggerDirectAutofill(tab, 'page');
      return;
    }
    if (info.menuItemId !== MENU_ID || !info.selectionText) return;
    const quote: Quote = {
      text: info.selectionText,
      pageTitle: tab?.title ?? '',
      pageUrl: info.pageUrl ?? tab?.url ?? '',
    };
    await openWindow(tab);
    await enqueue({ quote });
  })();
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
        const state = getTabFrameState(tabId);
        state.topInjectedAt = Date.now();
        state.frameIds.add(0);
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
          sendResponse({ commands: [], authorized: false } satisfies PanelReadyReply);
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
                // cache is already updated synchronously; persist without blocking panel paint.
                void savePanelAuth(auth);
                return true;
              }
              return auth.verified[key]?.frameId === frameId;
            }
            return auth.verified[key]?.frameId === frameId;
          });
        }
        if (!authorized) {
          sendResponse({ commands: [], authorized: false } satisfies PanelReadyReply);
          return;
        }
        const tabId = sender.tab?.id;
        const tabIdProp = tabId !== undefined ? { tabId } : {};
        if (!(await isConsented())) {
          sendResponse({
            commands: [],
            authorized: true,
            ...tabIdProp,
            session: null,
            buildId: BUILD_ID,
          } satisfies PanelReadyReply);
          return;
        }
        const sessionKey = tabSessionStorageKey(tabId);
        // only the active tab's panel should drain queued commands/quotes so an
        // open window in a background tab cannot steal work meant for the front.
        if (sender.tab && !sender.tab.active) {
          const stored = await chrome.storage.session.get(sessionKey).catch(() => ({} as Record<string, unknown>));
          sendResponse({
            commands: [],
            authorized: true,
            ...tabIdProp,
            session: stored[sessionKey] ?? null,
            buildId: BUILD_ID,
          } satisfies PanelReadyReply);
          return;
        }
        const { pending, sessionVal } = await withPendingLock(async () => {
          const stored = await chrome.storage.session
            .get([PENDING_KEY, sessionKey])
            .catch(() => ({} as Record<string, unknown>));
          const rawPending = stored[PENDING_KEY] as Partial<Pending> | undefined;
          const drained: Pending =
            rawPending && Array.isArray(rawPending.commands)
              ? rawPending.quote
                ? { commands: rawPending.commands, quote: rawPending.quote }
                : { commands: rawPending.commands }
              : EMPTY_PENDING;
          if (rawPending !== undefined) {
            await chrome.storage.session.remove(PENDING_KEY).catch(() => {});
          }
          return { pending: drained, sessionVal: stored[sessionKey] ?? null };
        });
        sendResponse({
          ...pending,
          authorized: true,
          ...tabIdProp,
          session: sessionVal,
          buildId: BUILD_ID,
        } satisfies PanelReadyReply);
        if (pendingCircle && Date.now() - pendingCircle.at < PENDING_CIRCLE_TTL_MS) {
          const payload = pendingCircle.payload;
          pendingCircle = null;
          setTimeout(() => {
            chrome.runtime.sendMessage(payload).catch(() => {});
          }, 40);
        } else {
          pendingCircle = null;
        }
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

    case 'count-page-fields': {
      void (async () => {
        if (!(await isAuthorizedPanelSender(sender))) {
          sendResponse({ ok: false, error: 'unauthorized sender.' } satisfies FieldCountReply);
          return;
        }
        const tab = await resolveTargetTab(sender);
        if (!tab?.id) {
          sendResponse({ ok: true, status: 'unavailable', known: 0, total: 0 } satisfies FieldCountReply);
          return;
        }
        const settings = await loadSettings();
        if (settings.autofillMode === 'off') {
          sendResponse({
            ok: true,
            status: 'blocked',
            blockedReason: 'off',
            known: 0,
            total: 0,
          } satisfies FieldCountReply);
          return;
        }
        const decision = evaluatePageSafety({
          url: tab.url,
          title: tab.title,
          blockedDomains: settings.blockedDomains,
        });
        if (!decision.allowAutofill || decision.category === 'quizzes' || decision.category === 'emails') {
          sendResponse({
            ok: true,
            status: 'blocked',
            blockedReason: 'site',
            known: 0,
            total: 0,
          } satisfies FieldCountReply);
          return;
        }
        const reply = (await tell(tab.id, { type: 'count-page-fields' })) as FieldCountReply | null;
        sendResponse(
          reply ?? ({ ok: true, status: 'unavailable', known: 0, total: 0 } satisfies FieldCountReply),
        );
      })();
      return true;
    }

    case 'capture-tab': {
      void (async () => {
        if (!(await isAuthorizedPanelSender(sender))) {
          sendResponse({ ok: false, error: 'unauthorized sender.' } satisfies CaptureReply);
          return;
        }
        const scope = isValidAutofillScope(message.snapshotScope) ? message.snapshotScope : 'viewport';
        // a message from the ui iframe carries the tab it is floating over.
        const tab = await resolveTargetTab(sender);
        sendResponse(
          tab
            ? await captureTab(tab, message.includeSnapshot !== false, scope)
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
        if (!(await isAuthorizedPanelSender(sender))) {
          sendResponse({ ok: false, error: 'unauthorized sender.' } satisfies AckReply);
          return;
        }
        if (message.type === 'set-suggestions' && !isValidPlanPayload(message.plan)) {
          sendResponse({ ok: false, error: 'invalid autofill plan.' } satisfies AckReply);
          return;
        }
        if (
          message.type === 'replace-active-field' &&
          (typeof message.value !== 'string' || message.value.length > 20_000)
        ) {
          sendResponse({ ok: false, error: 'invalid field value.' } satisfies AckReply);
          return;
        }
        if (
          message.type === 'snapshot-page' &&
          message.scope !== undefined &&
          !isValidAutofillScope(message.scope)
        ) {
          sendResponse({ ok: false, error: 'invalid snapshot scope.' } satisfies AckReply);
          return;
        }
        const tab = await resolveTargetTab(sender);
        if (!tab?.id) {
          sendResponse({ ok: false, error: 'no active tab.' } satisfies AckReply);
          return;
        }
        if (
          message.type === 'snapshot-page' ||
          message.type === 'set-suggestions' ||
          message.type === 'start-circle-select' ||
          message.type === 'read-active-field' ||
          message.type === 'replace-active-field'
        ) {
          const settings = await loadSettings();
          const guard = evaluatePageSafety({
            url: tab.url,
            title: tab.title,
            blockedDomains: settings.blockedDomains,
          });
          if (!guard.allowAutofill) {
            sendResponse({
              ok: false,
              error: guard.reason ?? 'protected page — autofill disabled here.',
            } satisfies AckReply);
            return;
          }
        }
        const reply = (await tell(tab.id, message)) as AckReply | SnapshotReply | null;
        if (message.type === 'snapshot-page' && reply && 'snapshot' in reply && reply.ok) {
          const settings = await loadSettings();
          const postGuard = evaluatePageSafety({
            url: reply.snapshot.url || tab.url,
            title: reply.snapshot.title || tab.title,
            pageText: reply.snapshot.pageText,
            fields: reply.snapshot.fields,
            hasCaptchaFrame: reply.snapshot.hasCaptchaFrame,
            hasPasswordOnlyForm: reply.snapshot.hasPasswordOnlyForm,
            blockedDomains: settings.blockedDomains,
          });
          if (!postGuard.allowAutofill) {
            sendResponse({
              ok: false,
              error: postGuard.reason ?? 'protected page — autofill disabled here.',
            } satisfies SnapshotReply);
            return;
          }
        }
        sendResponse(reply ?? { ok: false, error: 'page script unavailable.' });
      })();
      return true;
    }

    case 'circle-selected': {
      void (async () => {
        if (!isTopFrameContentSender(sender) || !isValidCircleRect(message.rect)) {
          sendResponse({ ok: false, error: 'unauthorized circle selection.' } satisfies AckReply);
          return;
        }
        const tab = await resolveTargetTab(sender);
        if (!tab?.id) {
          sendResponse({ ok: false, error: 'no active tab.' } satisfies AckReply);
          return;
        }
        const captured = await captureTab(tab, true);
        if (captured.ok) {
          const snappedText =
            typeof message.snappedText === 'string' ? message.snappedText.slice(0, 2000) : undefined;
          const circlePayload: Extract<RuntimeMessage, { type: 'circle-captured' }> = {
            type: 'circle-captured',
            dataUrl: captured.dataUrl,
            rect: message.rect,
            ...(snappedText ? { snappedText } : {}),
            snapshot: captured.snapshot ?? null,
          };
          const wasOpen = await isOpenForTab(tab.id);
          await showIn(tab);
          await setOpenForTab(tab.id, true);
          if (wasOpen) {
            pendingCircle = null;
            await delay(40);
            chrome.runtime.sendMessage(circlePayload).catch(() => {
              pendingCircle = { payload: circlePayload, at: Date.now() };
            });
          } else {
            // freshly mounted iframe drains this cleanly on `panel-ready`.
            pendingCircle = { payload: circlePayload, at: Date.now() };
          }
        }
        sendResponse({ ok: captured.ok } satisfies AckReply);
      })();
      return true;
    }

    case 'frame-alive': {
      const tabId = sender.tab?.id;
      if (tabId !== undefined && typeof sender.frameId === 'number' && sender.frameId >= 0) {
        recordTabFrameIds(tabId, [sender.frameId]);
      }
      sendResponse({ ok: true } satisfies AckReply);
      return false;
    }

    case 'shortcut-triggered': {
      void (async () => {
        if (!isValidShortcutAction(message.action)) {
          sendResponse({ ok: false, error: 'invalid shortcut action.' } satisfies AckReply);
          return;
        }
        const fromPanel = await isAuthorizedPanelSender(sender);
        if (!fromPanel && (!sender.tab?.id || sender.tab.active === false)) {
          sendResponse({ ok: false, error: 'unauthorized shortcut sender.' } satisfies AckReply);
          return;
        }
        const tab = await resolveTargetTab(sender);
        if (tab?.id !== undefined && typeof sender.frameId === 'number' && !fromPanel) {
          recordTabFrameIds(tab.id, [sender.frameId]);
        }
        await dispatchShortcutAction(message.action, tab);
        sendResponse({ ok: true } satisfies AckReply);
      })();
      return true;
    }

    case 'remote-suggestion-key': {
      void (async () => {
        if (
          !isTopFrameContentSender(sender) ||
          (message.action !== 'accept' && message.action !== 'dismiss')
        ) {
          sendResponse({ ok: false, error: 'unauthorized suggestion key.' } satisfies AckReply);
          return;
        }
        const tab = await resolveTargetTab(sender);
        if (tab?.id !== undefined) {
          const state = getTabFrameState(tab.id);
          const remoteFrames = [...state.suggestionFrames].filter((id) => id !== 0);
          if (message.action === 'dismiss') {
            await routeClearSuggestions(tab.id);
            chrome.runtime.sendMessage({ type: 'suggestions-dismissed' } satisfies RuntimeMessage).catch(() => {});
          } else if (remoteFrames.length > 0) {
            await tellFrame(tab.id, remoteFrames[0]!, { type: 'accept-suggestions' });
          }
        }
        sendResponse({ ok: true } satisfies AckReply);
      })();
      return true;
    }

    case 'autofill-applied': {
      const tabId = sender.tab?.id;
      if (
        tabId !== undefined &&
        sender.tab?.active !== false &&
        message.result &&
        typeof message.result === 'object' &&
        Array.isArray(message.result.outcomes)
      ) {
        const state = getTabFrameState(tabId);
        if (typeof message.result.applyId === 'string' && typeof sender.frameId === 'number') {
          state.undoBatches.set(message.result.applyId, [
            { frameId: sender.frameId, frameApplyId: message.result.applyId },
          ]);
          state.lastUndoKey = message.result.applyId;
        }
        if (!message.remainingPlan && typeof sender.frameId === 'number') {
          state.suggestionFrames.delete(sender.frameId);
          if (state.suggestionFrames.size === 0) {
            void tellFrame(tabId, 0, { type: 'set-remote-suggestions', active: false });
          }
        }
        const effectiveSource = message.source ?? state.lastSuggestedSource;
        if (message.appliedFills?.length && effectiveSource) {
          if (effectiveSource === 'ai') {
            void recordTabFilledValues(tabId, {
              ai: message.appliedFills.map((f) => f.value).filter(Boolean),
            });
          } else {
            const memoryRecs: FilledValueRecord[] = message.appliedFills.map((f) => {
              const scope = detectPersonScope(f.label);
              const qKey = questionKeyForLabel(f.label, scope) ?? `${scope}:other`;
              return { value: f.value, category: slotCategoryForKey(qKey, f.value) };
            });
            void recordTabFilledValues(tabId, { memory: memoryRecs });
          }
        } else if (state.lastSuggestedPlan) {
          recordAppliedValuesForSession(
            tabId,
            state,
            state.lastSuggestedPlan,
            message.result,
            effectiveSource,
          );
        }
      }
      return false;
    }

    case 'get-top-domain': {
      const domain = topLevelDomain(sender.tab?.url);
      sendResponse({ ok: true, domain } satisfies TopDomainReply);
      return false;
    }

    case 'get-host-font': {
      void readHostFontBase64().then((reply) => sendResponse(reply));
      return true;
    }

    case 'has-any-card-field': {
      void (async () => {
        const tabId = sender.tab?.id;
        if (tabId === undefined) {
          sendResponse({ ok: true, hasCard: false } satisfies CardFieldCheckReply);
          return;
        }
        const state = getTabFrameState(tabId);
        const frameIds = [...state.frameIds];
        const replies = await Promise.all(
          frameIds.map(
            (frameId) =>
              tellFrame(tabId, frameId, { type: 'check-card-field' }, 300) as Promise<CardFieldCheckReply | null>,
          ),
        );
        sendResponse({
          ok: true,
          hasCard: replies.some((r) => r?.hasCard === true),
        } satisfies CardFieldCheckReply);
      })();
      return true;
    }

    case 'record-filled-values': {
      const tabId = sender.tab?.id;
      if (tabId !== undefined) {
        void recordTabFilledValues(tabId, {
          ...(message.memory ? { memory: message.memory } : {}),
          ...(message.ai ? { ai: message.ai } : {}),
        }).then(() => sendResponse({ ok: true } satisfies AckReply));
        return true;
      }
      sendResponse({ ok: false, error: 'no tab id' } satisfies AckReply);
      return false;
    }

    case 'get-filled-values': {
      void (async () => {
        if (!(await isAuthorizedPanelSender(sender))) {
          sendResponse({ ok: false, error: 'unauthorized sender.' } satisfies FilledValuesReply);
          return;
        }
        const current = await resolveTargetTab(sender);
        if (current?.id === undefined) {
          sendResponse({ ok: true, filled: { memory: [], ai: [] } } satisfies FilledValuesReply);
          return;
        }
        const tabId = current.id;
        const state = getTabFrameState(tabId);
        const frameIds = [...state.frameIds];
        const [stored, frameReplies] = await Promise.all([
          loadTabFilledValues(tabId),
          Promise.all(
            frameIds.map(
              (frameId) =>
                tellFrame(
                  tabId,
                  frameId,
                  { type: 'get-local-filled-values' },
                  120,
                ) as Promise<LocalFilledValuesReply | null>,
            ),
          ),
        ]);
        let merged = stored;
        const newMem: FilledValueRecord[] = [];
        const newAi: string[] = [];
        for (const reply of frameReplies) {
          if (!reply?.ok) continue;
          if (Array.isArray(reply.memory)) newMem.push(...reply.memory);
          if (Array.isArray(reply.ai)) newAi.push(...reply.ai);
        }
        if (newMem.length > 0 || newAi.length > 0) {
          merged = mergeTabFilledValues(stored, { memory: newMem, ai: newAi });
          void recordTabFilledValues(tabId, { memory: newMem, ai: newAi });
        }
        sendResponse({ ok: true, filled: merged } satisfies FilledValuesReply);
      })();
      return true;
    }

    case 'set-site-preference': {
      void (async () => {
        if (!sender.tab?.id || typeof message.questionKey !== 'string' || typeof message.answerId !== 'string') {
          sendResponse({ ok: false } satisfies AckReply);
          return;
        }
        const domain = topLevelDomain(sender.tab.url);
        if (!domain) {
          sendResponse({ ok: false } satisfies AckReply);
          return;
        }
        const memory = await loadMemory();
        const next = setSitePreferredAnswer(memory, domain, message.questionKey, message.answerId);
        await saveMemory(next);
        sendResponse({ ok: true } satisfies AckReply);
      })();
      return true;
    }

    case 'remember-candidates-update': {
      void (async () => {
        const tabId = sender.tab?.id;
        if (tabId === undefined || sender.tab?.active === false || !Array.isArray(message.candidates)) {
          sendResponse({ ok: false } satisfies AckReply);
          return;
        }
        const topDomain = topLevelDomain(sender.tab?.url);
        if (!topDomain) {
          sendResponse({ ok: false } satisfies AckReply);
          return;
        }
        const [memory, settings] = await Promise.all([loadMemory(), loadSettings()]);
        if (settings.autofillMode === 'off' || memory.ignoredSites.includes(topDomain)) {
          sendResponse({ ok: true } satisfies AckReply);
          return;
        }
        const safety = evaluatePageSafety({
          url: sender.tab?.url,
          title: sender.tab?.title,
          blockedDomains: settings.blockedDomains,
        });
        if (!safety.allowAutofill || safety.category === 'quizzes' || safety.category === 'emails') {
          sendResponse({ ok: true } satisfies AckReply);
          return;
        }
        const sanitized = coercePendingRemember({
          topDomain,
          items: message.candidates,
          submitted: message.submitted === true,
          shownAfterSubmit: false,
          updatedAt: Date.now(),
        });
        if (!sanitized || sanitized.items.length === 0) {
          sendResponse({ ok: true } satisfies AckReply);
          return;
        }
        await withPendingRememberLock(async () => {
          const existing = await loadPendingRemember(tabId);
          const merged = mergePendingRemember(existing, sanitized.items, topDomain);
          if (message.submitted === true) {
            const outcome = transitionPendingRemember(merged, 'submit');
            if (outcome.nextState) await savePendingRemember(tabId, outcome.nextState);
            if (outcome.action === 'show-bubble' && outcome.nextState) {
              clearGraceTimer(tabId);
              await showRememberBubbleForTab(tabId, outcome.nextState);
            }
          } else {
            delete merged.loadingAt;
            delete merged.completedAt;
            await savePendingRemember(tabId, merged);
            if (!merged.submitted) {
              await showRememberBubbleForTab(tabId, merged);
            }
          }
        });
        sendResponse({ ok: true } satisfies AckReply);
      })();
      return true;
    }

    case 'remember-form-submitted': {
      void (async () => {
        const tabId = sender.tab?.id;
        if (tabId === undefined) {
          sendResponse({ ok: false } satisfies AckReply);
          return;
        }
        await withPendingRememberLock(async () => {
          const existing = await loadPendingRemember(tabId);
          const outcome = transitionPendingRemember(existing, 'submit');
          if (!outcome.nextState) return;
          await savePendingRemember(tabId, outcome.nextState);
          if (outcome.action === 'show-bubble') {
            clearGraceTimer(tabId);
            await showRememberBubbleForTab(tabId, outcome.nextState);
          }
        });
        sendResponse({ ok: true } satisfies AckReply);
      })();
      return true;
    }

    case 'remember-save': {
      void (async () => {
        if (!isTopFrameContentSender(sender) || !Array.isArray(message.items)) {
          sendResponse({ ok: false } satisfies AckReply);
          return;
        }
        const tabId = sender.tab!.id!;
        const shown = await loadShownRemember(tabId);
        if (!shown || shown.items.length === 0) {
          sendResponse({ ok: false } satisfies AckReply);
          return;
        }
        const allowedByKey = new Map(
          shown.items.map((item) => [`${item.questionKey}\0${item.value.trim()}`, item]),
        );
        const topDomain = topLevelDomain(sender.tab?.url);
        let memory = await loadMemory();
        let savedCount = 0;
        for (const item of message.items) {
          if (!item || typeof item.value !== 'string' || typeof item.questionKey !== 'string') continue;
          const val = item.value.trim();
          const shownItem = allowedByKey.get(`${item.questionKey}\0${val}`);
          if (!shownItem) continue;
          if (val.length < 2 || looksLikeSensitiveValue(val)) continue;
          memory = upsertMemoryAnswer(memory, {
            label: shownItem.displayLabel,
            value: val,
            personScope: shownItem.personScope,
            mode: item.mode === 'replace' ? 'replace' : 'add',
            sourceDomain: topDomain ?? shownItem.sourceDomain,
          });
          savedCount++;
        }
        if (savedCount === 0) {
          sendResponse({ ok: false } satisfies AckReply);
          return;
        }
        await saveMemory(memory);
        await clearPendingRemember(tabId);
        await clearShownRemember(tabId);
        void tellFrame(tabId, 0, { type: 'hide-remember-bubble' });
        sendResponse({ ok: true } satisfies AckReply);
      })();
      return true;
    }

    case 'remember-ignore': {
      void (async () => {
        if (!isTopFrameContentSender(sender)) {
          sendResponse({ ok: false } satisfies AckReply);
          return;
        }
        const tabId = sender.tab!.id!;
        await clearPendingRemember(tabId);
        await clearShownRemember(tabId);
        void tellFrame(tabId, 0, { type: 'hide-remember-bubble' });
        sendResponse({ ok: true } satisfies AckReply);
      })();
      return true;
    }

    case 'remember-mute-site': {
      void (async () => {
        if (!isTopFrameContentSender(sender)) {
          sendResponse({ ok: false } satisfies AckReply);
          return;
        }
        const tabId = sender.tab!.id!;
        const topDomain = topLevelDomain(sender.tab?.url);
        if (topDomain) {
          const memory = await loadMemory();
          await saveMemory(ignoreSiteForRemember(memory, topDomain));
        }
        await clearPendingRemember(tabId);
        await clearShownRemember(tabId);
        void tellFrame(tabId, 0, { type: 'hide-remember-bubble' });
        sendResponse({ ok: true } satisfies AckReply);
      })();
      return true;
    }

    case 'list-tabs': {
      void (async () => {
        if (!(await isAuthorizedPanelSender(sender))) {
          sendResponse({ ok: false, error: 'unauthorized sender.' } satisfies TabsListReply);
          return;
        }
        try {
          const current = await resolveTargetTab(sender);
          const allTabs = await chrome.tabs.query(
            current?.windowId !== undefined
              ? { windowId: current.windowId }
              : { currentWindow: true },
          );
          const settings = await loadSettings();
          const summaries: TabSummary[] = allTabs
            .filter(
              (t): t is chrome.tabs.Tab & { id: number; url: string } =>
                typeof t.id === 'number' &&
                t.id !== current?.id &&
                (current === null || t.incognito === current.incognito) &&
                typeof t.url === 'string' &&
                isInjectable(t.url) &&
                evaluatePageSafety({
                  url: t.url,
                  title: t.title,
                  blockedDomains: settings.blockedDomains,
                }).allowCapture,
            )
            .slice(0, 20)
            .map((t) => ({
              id: t.id,
              title: (t.title || t.url).slice(0, 90),
              url: t.url,
              ...(t.favIconUrl ? { favIconUrl: t.favIconUrl } : {}),
            }));
          sendResponse({ ok: true, tabs: summaries } satisfies TabsListReply);
        } catch (error) {
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : 'could not list open tabs.',
          } satisfies TabsListReply);
        }
      })();
      return true;
    }

    case 'read-tab-context': {
      void (async () => {
        if (!(await isAuthorizedPanelSender(sender))) {
          sendResponse({ ok: false, error: 'unauthorized sender.' } satisfies TabContextReply);
          return;
        }
        try {
          const current = await resolveTargetTab(sender);
          const targetTab =
            typeof message.tabId === 'number' && Number.isInteger(message.tabId)
              ? await chrome.tabs.get(message.tabId).catch(() => null)
              : current;
          if (
            !targetTab?.id ||
            !isInjectable(targetTab.url) ||
            (current &&
              (targetTab.windowId !== current.windowId ||
                targetTab.incognito !== current.incognito))
          ) {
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
          if (!tabGuard.allowCapture) {
            sendResponse({
              ok: false,
              error: tabGuard.reason ?? 'selected tab is protected and cannot be read.',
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
          if (reply.recentMemoryFills?.length) {
            await recordTabFilledValues(targetTab.id, { memory: reply.recentMemoryFills });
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

    case 'suggestions-dismissed': {
      const tabId = sender.tab?.id;
      if (tabId !== undefined) {
        const state = getTabFrameState(tabId);
        if (typeof sender.frameId === 'number') state.suggestionFrames.delete(sender.frameId);
        if (state.suggestionFrames.size === 0) {
          void tellFrame(tabId, 0, { type: 'set-remote-suggestions', active: false });
        }
      }
      return false;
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

    case 'apply-autofill': {
      void (async () => {
        if (!(await isAuthorizedPanelSender(sender)) || !isValidPlanPayload(message.plan)) {
          sendResponse({
            ok: false,
            appliedCount: 0,
            totalCount: 0,
            outcomes: [],
            error: 'unauthorized autofill request.',
          } satisfies AutofillResult);
          return;
        }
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
        const settings = await loadSettings();
        const guard = evaluatePageSafety({
          url: tab.url,
          title: tab.title,
          blockedDomains: settings.blockedDomains,
        });
        if (!guard.allowAutofill) {
          sendResponse({
            ok: false,
            appliedCount: 0,
            totalCount: message.plan.actions.length,
            outcomes: [],
            error: guard.reason ?? 'protected page — autofill disabled here.',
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
        if (!(await isAuthorizedPanelSender(sender))) {
          sendResponse({
            ok: false,
            restoredCount: 0,
            error: 'unauthorized sender.',
          } satisfies UndoResult);
          return;
        }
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
        await clearRuntimePendingState();
        await revokeConsent();
        await chrome.storage.session.clear().catch(() => {});
        await broadcastCleanupToOpenTabs();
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
        await clearRuntimePendingState();
        await broadcastCleanupToOpenTabs();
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
      // prevent a simultaneous global manifest command from double-toggling.
      recentActions.set('toggleWindow', Date.now());
      // the content script tells us what it did; the per-tab flag lives here
      // because a content script cannot write session storage.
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
    if (state) {
      state.topInjectedAt = 0;
      state.lastInjectedAt = 0;
      state.frameIds = new Set([0]);
      state.suggestionFrames.clear();
    }
    clearGraceTimer(tabId);
    void (async () => {
      if (!(await isConsented())) return;
      await clearTabFilledValues(tabId);
      // Point 4: never delete unsubmitted answers immediately on loading (submit may arrive right after).
      await withPendingRememberLock(async () => {
        const pending = await loadPendingRemember(tabId);
        const outcome = transitionPendingRemember(pending, 'loading');
        if (outcome.action === 'clear' || !outcome.nextState) {
          await clearPendingRemember(tabId);
        } else {
          await savePendingRemember(tabId, outcome.nextState);
        }
      });
    })();
    return;
  }
  if (info.status !== 'complete') return;
  void (async () => {
    if (await isOpenForTab(tabId)) {
      await showIn(tab);
    }
    if (!(await isConsented())) return;
    // Override #4 & Point 4: background pushes the bubble only when submitted answers are waiting,
    // or waits a short grace period for an in-flight submit message before clearing on simple reload.
    await withPendingRememberLock(async () => {
      const pending = await loadPendingRemember(tabId);
      const outcome = transitionPendingRemember(pending, 'complete');
      if (outcome.action === 'clear') {
        clearGraceTimer(tabId);
        await clearPendingRemember(tabId);
      } else if (outcome.action === 'show-bubble' && outcome.nextState) {
        clearGraceTimer(tabId);
        await savePendingRemember(tabId, outcome.nextState);
        if (await ensureTopFrameInjected(tab)) {
          await showRememberBubbleForTab(tabId, outcome.nextState);
        }
      } else if (outcome.action === 'wait-grace' && outcome.nextState) {
        await savePendingRemember(tabId, outcome.nextState);
        scheduleGraceExpiry(tabId);
      }
    });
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
  clearGraceTimer(tabId);
  tabFrames.delete(tabId);
  void clearPanelAuthForTab(tabId);
  void setOpenForTab(tabId, false);
  void clearTabSession(tabId);
  void clearTabFilledValues(tabId);
  void clearPendingRemember(tabId);
  void clearShownRemember(tabId);
});
