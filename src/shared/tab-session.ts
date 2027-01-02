// Per-tab panel UI session persistence backed by chrome.storage.session.
//
// Because the floating panel runs inside an iframe attached to the host page's
// shadow DOM, reloading a page or navigating to another URL in the same tab
// destroys and recreates that iframe. Keeping a bounded snapshot per tabId in
// chrome.storage.session preserves the active tab, questions/answers, and draft
// (never page text) across reloads and vanishes cleanly when the tab closes.

import { CONSENT_KEY, hasValidConsent, isConsented } from './consent';

export type PanelTabId = 'chat' | 'memory' | 'settings';

export interface PersistedChatEntry {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  reasoning?: string;
}

export interface ChatSessionState {
  entries: PersistedChatEntry[];
  draft: string;
}

export interface TabSessionState {
  tab: PanelTabId;
  chat: ChatSessionState;
  updatedAt: number;
}

export const TAB_SESSION_PREFIX = 'tab-session:';
export const TAB_SESSION_INDEX_KEY = 'tab-session-index';

const MAX_CHAT_ENTRIES = 60;
const MAX_STORED_SESSIONS = 12;

export function emptyChatSession(): ChatSessionState {
  return {
    entries: [],
    draft: '',
  };
}

export function emptyTabSession(): TabSessionState {
  return {
    tab: 'chat',
    chat: emptyChatSession(),
    updatedAt: 0,
  };
}

export function tabSessionStorageKey(tabId: number | null | undefined): string {
  if (typeof tabId === 'number' && Number.isInteger(tabId) && tabId >= 0) {
    return `${TAB_SESSION_PREFIX}${tabId}`;
  }
  return `${TAB_SESSION_PREFIX}standalone`;
}

function coercePanelTabId(value: unknown): PanelTabId {
  if (value === 'settings') return 'settings';
  if (value === 'memory') return 'memory';
  return 'chat';
}

function coerceChatEntries(raw: unknown): PersistedChatEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: PersistedChatEntry[] = [];
  for (const item of raw.slice(-MAX_CHAT_ENTRIES)) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Partial<PersistedChatEntry>;
    if (
      typeof e.id !== 'number' ||
      !Number.isInteger(e.id) ||
      (e.role !== 'user' && e.role !== 'assistant') ||
      typeof e.text !== 'string'
    ) {
      continue;
    }
    out.push({
      id: e.id,
      role: e.role,
      text: e.text,
      ...(typeof e.reasoning === 'string' && e.reasoning ? { reasoning: e.reasoning } : {}),
    });
  }
  return out;
}

export function coerceTabSession(raw: unknown): TabSessionState {
  if (!raw || typeof raw !== 'object') return emptyTabSession();
  const input = raw as Partial<TabSessionState>;
  const rawChat = (input.chat ?? {}) as Partial<ChatSessionState>;

  const chat: ChatSessionState = {
    entries: coerceChatEntries(rawChat.entries),
    draft: typeof rawChat.draft === 'string' ? rawChat.draft.slice(0, 8000) : '',
  };

  return {
    tab: coercePanelTabId(input.tab),
    chat,
    updatedAt:
      typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt) ? input.updatedAt : 0,
  };
}

function boundTabSession(state: TabSessionState): TabSessionState {
  return {
    tab: state.tab,
    updatedAt: state.updatedAt,
    chat: {
      entries: state.chat.entries.slice(-MAX_CHAT_ENTRIES),
      draft: state.chat.draft.slice(0, 8000),
    },
  };
}

function getSessionStorage(): chrome.storage.StorageArea | null {
  if (typeof chrome === 'undefined') return null;
  return chrome.storage?.session ?? null;
}

const memorySessions = new Map<string, TabSessionState>();
const writeChains = new Map<string, Promise<void>>();
const sessionGenerations = new Map<string, number>();
let sessionEpoch = 0;
let boundOnChanged: typeof chrome.storage.onChanged | null = null;
let indexLock: Promise<void> = Promise.resolve();

function ensureConsentListener(): void {
  const onChanged = typeof chrome !== 'undefined' ? chrome.storage?.onChanged : undefined;
  if (!onChanged || onChanged === boundOnChanged || typeof onChanged.addListener !== 'function') {
    return;
  }
  boundOnChanged = onChanged;
  onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && CONSENT_KEY in changes && !hasValidConsent(changes[CONSENT_KEY]?.newValue)) {
      sessionEpoch += 1;
      memorySessions.clear();
    }
  });
}

function withIndexLock(fn: () => Promise<void>): Promise<void> {
  const next = indexLock.then(fn, fn);
  indexLock = next.catch(() => {});
  return next;
}

/** populates the per-tab session cache synchronously from a bundled worker payload. */
export function hydrateTabSessionFromRaw(
  tabId: number | null | undefined,
  raw: unknown,
): TabSessionState {
  ensureConsentListener();
  const key = tabSessionStorageKey(tabId);
  sessionGenerations.set(key, (sessionGenerations.get(key) ?? 0) + 1);
  const coerced = coerceTabSession(raw);
  memorySessions.set(key, coerced);
  return coerced;
}

export async function loadTabSession(tabId: number | null | undefined): Promise<TabSessionState> {
  ensureConsentListener();
  const key = tabSessionStorageKey(tabId);
  const storage = getSessionStorage();
  if (!storage) return memorySessions.get(key) ?? emptyTabSession();
  if (!(await isConsented())) {
    memorySessions.delete(key);
    return emptyTabSession();
  }
  try {
    const stored = await storage.get(key);
    const coerced = coerceTabSession(stored[key]);
    memorySessions.set(key, coerced);
    return coerced;
  } catch {
    return memorySessions.get(key) ?? emptyTabSession();
  }
}

async function touchSessionIndex(storage: chrome.storage.StorageArea, key: string): Promise<void> {
  try {
    if (!(await isConsented())) return;
    const stored = await storage.get(TAB_SESSION_INDEX_KEY);
    const raw = Array.isArray(stored[TAB_SESSION_INDEX_KEY]) ? stored[TAB_SESSION_INDEX_KEY] : [];
    const next = raw.filter((entry): entry is string => typeof entry === 'string' && entry !== key);
    next.push(key);
    const evicted = next.length > MAX_STORED_SESSIONS ? next.slice(0, next.length - MAX_STORED_SESSIONS) : [];
    const trimmed = next.slice(-MAX_STORED_SESSIONS);
    if (!(await isConsented())) return;
    await storage.set({ [TAB_SESSION_INDEX_KEY]: trimmed });
    if (evicted.length > 0) {
      await storage.remove(evicted).catch(() => {});
    }
  } catch {
    // non-fatal LRU bookkeeping
  }
}

export function patchTabSession(
  tabId: number | null | undefined,
  patch: {
    tab?: PanelTabId;
    chat?: Partial<ChatSessionState>;
  },
): Promise<void> {
  ensureConsentListener();
  const key = tabSessionStorageKey(tabId);
  const gen = sessionGenerations.get(key) ?? 0;
  const epoch = sessionEpoch;
  const base = memorySessions.get(key) ?? emptyTabSession();
  const merged: TabSessionState = {
    tab: patch.tab ?? base.tab,
    chat: patch.chat ? { ...base.chat, ...patch.chat } : base.chat,
    updatedAt: Date.now(),
  };
  const bounded = boundTabSession(merged);
  memorySessions.set(key, bounded);

  const storage = getSessionStorage();
  if (!storage) return Promise.resolve();

  const prev = writeChains.get(key) ?? Promise.resolve();
  const chained = prev
    .catch(() => {})
    .then(async () => {
      const okBefore = await isConsented();
      if (!okBefore || (sessionGenerations.get(key) ?? 0) !== gen || sessionEpoch !== epoch) {
        if (!okBefore) memorySessions.delete(key);
        return;
      }
      try {
        await storage.set({ [key]: memorySessions.get(key) ?? bounded });
        if (!(await isConsented()) || sessionEpoch !== epoch) {
          memorySessions.clear();
          await storage.remove([key, TAB_SESSION_INDEX_KEY]).catch(() => {});
          return;
        }
        if ((sessionGenerations.get(key) ?? 0) !== gen) return;
        await withIndexLock(() => touchSessionIndex(storage, key));
      } catch {
        // non-fatal storage error
      }
    });

  writeChains.set(key, chained);
  return chained;
}

export function clearTabSession(tabId: number | null | undefined): Promise<void> {
  ensureConsentListener();
  const key = tabSessionStorageKey(tabId);
  sessionGenerations.set(key, (sessionGenerations.get(key) ?? 0) + 1);
  memorySessions.delete(key);
  const storage = getSessionStorage();
  if (!storage) return Promise.resolve();

  const prev = writeChains.get(key) ?? Promise.resolve();
  const chained = prev
    .catch(() => {})
    .then(async () => {
      try {
        await storage.remove(key);
        if (!(await isConsented())) return;
        await withIndexLock(async () => {
          if (!(await isConsented())) return;
          const stored = await storage.get(TAB_SESSION_INDEX_KEY);
          if (Array.isArray(stored[TAB_SESSION_INDEX_KEY])) {
            const next = stored[TAB_SESSION_INDEX_KEY].filter((entry) => entry !== key);
            await storage.set({ [TAB_SESSION_INDEX_KEY]: next });
          }
        });
      } catch {
        // ignore cleanup failure
      }
    });

  writeChains.set(key, chained);
  return chained;
}
