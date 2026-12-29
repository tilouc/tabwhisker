// Per-tab panel UI session persistence backed by chrome.storage.session.
//
// Because the floating panel runs inside an iframe attached to the host page's
// shadow DOM, reloading a page or navigating to another URL in the same tab
// destroys and recreates that iframe. Keeping a bounded snapshot per tabId in
// chrome.storage.session ensures the active tab, Solve conversation, Chat
// conversation, drafts, attached tabs, and queued screenshots survive reloads
// and same-tab navigations seamlessly, and vanish cleanly when the tab closes.

import { isAutofillScope, type AutofillScope } from './autofill';
import { CONSENT_KEY, hasValidConsent, isConsented } from './consent';
import type { Price } from './pricing';
import type { TabContext } from './protocol';
import type { Part, Turn, Usage } from './types';

export type PanelTabId = 'chat' | 'memory' | 'settings';
export type SolveMode = 'solve' | 'autofill';

export interface PersistedSolveEntry {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  modelText?: string;
  reasoning?: string;
  autofillSummary?: string;
}

export interface PersistedAttachedShot {
  dataUrl: string;
  base64: string;
}

export interface PersistedChatEntry {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  modelText?: string;
  autofillSummary?: string;
  reasoning?: string;
  shots: PersistedAttachedShot[];
}

export interface PersistedQueuedShot {
  id: string;
  dataUrl: string;
  base64: string;
  somBase64?: string;
  bytes: number;
  cropped?: boolean;
  snappedText?: string;
}

export interface PersistedChatUsage {
  usage: Usage;
  price: Price | null;
  model: string;
}

export interface SolveSessionState {
  entries: PersistedSolveEntry[];
  answer: string;
  note: string;
  mode: SolveMode;
  activeAutofillScope?: AutofillScope;
  nextActions: string[];
  attachedTabs: TabContext[];
  shots: PersistedQueuedShot[];
  hydratedAutofillAt: number;
}

export interface ChatSessionState {
  entries: PersistedChatEntry[];
  grounding: Turn[];
  draft: string;
  nextActions: string[];
  attachedTabs: TabContext[];
  shots: PersistedQueuedShot[];
  lastUsage: PersistedChatUsage | null;
}

export interface TabSessionState {
  tab: PanelTabId;
  solve: SolveSessionState;
  chat: ChatSessionState;
  updatedAt: number;
}

export const TAB_SESSION_PREFIX = 'tab-session:';
export const TAB_SESSION_INDEX_KEY = 'tab-session-index';

const MAX_SOLVE_ENTRIES = 40;
const MAX_CHAT_ENTRIES = 60;
const MAX_NEXT_ACTIONS = 8;
const MAX_ATTACHED_TABS = 3;
const MAX_QUEUED_SHOTS = 5;
const MAX_STORED_SESSIONS = 12;
/** Keep base64 image payloads well within chrome.storage.session's 10 MB quota. */
const MAX_SESSION_IMAGE_CHARS = 1_600_000;

export function emptySolveSession(): SolveSessionState {
  return {
    entries: [],
    answer: '',
    note: '',
    mode: 'solve',
    nextActions: [],
    attachedTabs: [],
    shots: [],
    hydratedAutofillAt: 0,
  };
}

export function emptyChatSession(): ChatSessionState {
  return {
    entries: [],
    grounding: [],
    draft: '',
    nextActions: [],
    attachedTabs: [],
    shots: [],
    lastUsage: null,
  };
}

export function emptyTabSession(): TabSessionState {
  return {
    tab: 'chat',
    solve: emptySolveSession(),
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

function isSolveMode(value: unknown): value is SolveMode {
  return value === 'solve' || value === 'autofill';
}

function coerceStringList(raw: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim().slice(0, maxLen);
    if (trimmed) out.push(trimmed);
    if (out.length >= maxItems) break;
  }
  return out;
}

function coerceAttachedTabs(raw: unknown): TabContext[] {
  if (!Array.isArray(raw)) return [];
  const out: TabContext[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const t = item as Partial<TabContext>;
    if (
      typeof t.tabId !== 'number' ||
      !Number.isInteger(t.tabId) ||
      typeof t.title !== 'string' ||
      typeof t.url !== 'string' ||
      typeof t.text !== 'string'
    ) {
      continue;
    }
    out.push({
      tabId: t.tabId,
      title: t.title.slice(0, 200),
      url: t.url.slice(0, 1000),
      text: t.text.slice(0, 20_000),
    });
    if (out.length >= MAX_ATTACHED_TABS) break;
  }
  return out;
}

function coerceQueuedShots(raw: unknown): PersistedQueuedShot[] {
  if (!Array.isArray(raw)) return [];
  const out: PersistedQueuedShot[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Partial<PersistedQueuedShot>;
    if (
      typeof s.id !== 'string' ||
      !s.id ||
      typeof s.dataUrl !== 'string' ||
      !s.dataUrl.startsWith('data:image/') ||
      typeof s.base64 !== 'string' ||
      !s.base64
    ) {
      continue;
    }
    out.push({
      id: s.id.slice(0, 64),
      dataUrl: s.dataUrl,
      base64: s.base64,
      ...(typeof s.somBase64 === 'string' && s.somBase64 ? { somBase64: s.somBase64 } : {}),
      bytes: typeof s.bytes === 'number' && Number.isFinite(s.bytes) && s.bytes >= 0 ? s.bytes : 0,
      ...(s.cropped === true ? { cropped: true } : {}),
      ...(typeof s.snappedText === 'string' && s.snappedText
        ? { snappedText: s.snappedText.slice(0, 4000) }
        : {}),
    });
    if (out.length >= MAX_QUEUED_SHOTS) break;
  }
  return out;
}

function coerceSolveEntries(raw: unknown): PersistedSolveEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: PersistedSolveEntry[] = [];
  for (const item of raw.slice(-MAX_SOLVE_ENTRIES)) {
    if (!item || typeof item !== 'object') continue;
    const e = item as Partial<PersistedSolveEntry>;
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
      ...(typeof e.modelText === 'string' ? { modelText: e.modelText } : {}),
      ...(typeof e.reasoning === 'string' && e.reasoning ? { reasoning: e.reasoning } : {}),
      ...(typeof e.autofillSummary === 'string' && e.autofillSummary
        ? { autofillSummary: e.autofillSummary }
        : {}),
    });
  }
  return out;
}

function coerceAttachedShots(raw: unknown): PersistedAttachedShot[] {
  if (!Array.isArray(raw)) return [];
  const out: PersistedAttachedShot[] = [];
  for (const item of raw.slice(0, MAX_QUEUED_SHOTS)) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Partial<PersistedAttachedShot>;
    if (
      typeof s.dataUrl !== 'string' ||
      !s.dataUrl.startsWith('data:image/') ||
      typeof s.base64 !== 'string' ||
      !s.base64
    ) {
      continue;
    }
    out.push({ dataUrl: s.dataUrl, base64: s.base64 });
  }
  return out;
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
      ...(typeof e.modelText === 'string' ? { modelText: e.modelText } : {}),
      ...(typeof e.autofillSummary === 'string' && e.autofillSummary
        ? { autofillSummary: e.autofillSummary }
        : {}),
      ...(typeof e.reasoning === 'string' && e.reasoning ? { reasoning: e.reasoning } : {}),
      shots: coerceAttachedShots(e.shots),
    });
  }
  return out;
}

function coerceGrounding(raw: unknown): Turn[] {
  if (!Array.isArray(raw)) return [];
  const out: Turn[] = [];
  for (const item of raw.slice(0, 6)) {
    if (!item || typeof item !== 'object') continue;
    const turn = item as Partial<Turn>;
    if ((turn.role !== 'user' && turn.role !== 'assistant') || !Array.isArray(turn.parts)) {
      continue;
    }
    const parts: Part[] = [];
    for (const part of turn.parts) {
      if (!part || typeof part !== 'object') continue;
      if (part.kind === 'text' && typeof part.text === 'string') {
        parts.push({ kind: 'text', text: part.text });
      }
    }
    if (parts.length > 0) out.push({ role: turn.role, parts });
  }
  return out;
}

function coerceLastUsage(raw: unknown): PersistedChatUsage | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<PersistedChatUsage>;
  if (!candidate.usage || typeof candidate.usage !== 'object' || typeof candidate.model !== 'string') {
    return null;
  }
  const u = candidate.usage as Partial<Usage>;
  if (typeof u.inputTokens !== 'number' || typeof u.outputTokens !== 'number') return null;
  let price: Price | null = null;
  if (candidate.price && typeof candidate.price === 'object') {
    const p = candidate.price as Partial<Price>;
    if (typeof p.input === 'number' && typeof p.output === 'number') {
      price = {
        input: p.input,
        output: p.output,
      };
    }
  }
  return {
    usage: {
      inputTokens: u.inputTokens,
      outputTokens: u.outputTokens,
      ...(typeof u.cacheReadTokens === 'number' ? { cacheReadTokens: u.cacheReadTokens } : {}),
      ...(typeof u.cacheWriteTokens === 'number' ? { cacheWriteTokens: u.cacheWriteTokens } : {}),
    },
    price,
    model: candidate.model,
  };
}

export function coerceTabSession(raw: unknown): TabSessionState {
  if (!raw || typeof raw !== 'object') return emptyTabSession();
  const input = raw as Partial<TabSessionState>;
  const rawSolve = (input.solve ?? {}) as Partial<SolveSessionState>;
  const rawChat = (input.chat ?? {}) as Partial<ChatSessionState>;

  const solve: SolveSessionState = {
    entries: coerceSolveEntries(rawSolve.entries),
    answer: typeof rawSolve.answer === 'string' ? rawSolve.answer : '',
    note: typeof rawSolve.note === 'string' ? rawSolve.note.slice(0, 8000) : '',
    mode: isSolveMode(rawSolve.mode) ? rawSolve.mode : 'solve',
    ...(isAutofillScope(rawSolve.activeAutofillScope)
      ? { activeAutofillScope: rawSolve.activeAutofillScope }
      : {}),
    nextActions: coerceStringList(rawSolve.nextActions, MAX_NEXT_ACTIONS, 120),
    attachedTabs: coerceAttachedTabs(rawSolve.attachedTabs),
    shots: coerceQueuedShots(rawSolve.shots),
    hydratedAutofillAt:
      typeof rawSolve.hydratedAutofillAt === 'number' && Number.isFinite(rawSolve.hydratedAutofillAt)
        ? rawSolve.hydratedAutofillAt
        : 0,
  };

  const chat: ChatSessionState = {
    entries: coerceChatEntries(rawChat.entries),
    grounding: coerceGrounding(rawChat.grounding),
    draft: typeof rawChat.draft === 'string' ? rawChat.draft.slice(0, 8000) : '',
    nextActions: coerceStringList(rawChat.nextActions, MAX_NEXT_ACTIONS, 120),
    attachedTabs: coerceAttachedTabs(rawChat.attachedTabs),
    shots: coerceQueuedShots(rawChat.shots),
    lastUsage: coerceLastUsage(rawChat.lastUsage),
  };

  return {
    tab: coercePanelTabId(input.tab),
    solve,
    chat,
    updatedAt:
      typeof input.updatedAt === 'number' && Number.isFinite(input.updatedAt) ? input.updatedAt : 0,
  };
}

function queuedShotChars(shot: PersistedQueuedShot): number {
  return shot.dataUrl.length + shot.base64.length + (shot.somBase64?.length ?? 0);
}

/**
 * Bounds a session snapshot so image data never exhausts chrome.storage.session.
 * Prioritizes queued shots first, then newest chat history shots, while ALWAYS
 * preserving every text message, answer, and draft intact.
 */
export function pruneTabSession(
  state: TabSessionState,
  imageBudgetChars = MAX_SESSION_IMAGE_CHARS,
): TabSessionState {
  let remaining = Math.max(0, imageBudgetChars);

  const keepQueued = (shots: PersistedQueuedShot[]): PersistedQueuedShot[] => {
    const kept: PersistedQueuedShot[] = [];
    for (const shot of shots.slice(-MAX_QUEUED_SHOTS)) {
      const compact: PersistedQueuedShot = {
        ...shot,
        // Drop redundant somBase64 first if tight; base64 + dataUrl suffice for display & follow-up.
        ...(remaining < queuedShotChars(shot) ? { somBase64: undefined } : {}),
      };
      if (compact.somBase64 === undefined) delete compact.somBase64;
      const cost = queuedShotChars(compact);
      if (cost <= remaining) {
        remaining -= cost;
        kept.push(compact);
      }
    }
    return kept;
  };

  const solveShots = keepQueued(state.solve.shots);
  const chatShots = keepQueued(state.chat.shots);

  const chatEntriesReversed = [...state.chat.entries.slice(-MAX_CHAT_ENTRIES)].reverse();
  const prunedChatEntriesReversed = chatEntriesReversed.map((entry) => {
    if (!entry.shots.length) return entry;
    const keptShots: PersistedAttachedShot[] = [];
    for (const shot of entry.shots) {
      const cost = shot.dataUrl.length + shot.base64.length;
      if (cost <= remaining) {
        remaining -= cost;
        keptShots.push(shot);
      }
    }
    return keptShots.length === entry.shots.length ? entry : { ...entry, shots: keptShots };
  });

  return {
    tab: state.tab,
    updatedAt: state.updatedAt,
    solve: {
      ...state.solve,
      entries: state.solve.entries.slice(-MAX_SOLVE_ENTRIES),
      nextActions: state.solve.nextActions.slice(0, MAX_NEXT_ACTIONS),
      attachedTabs: state.solve.attachedTabs.slice(0, MAX_ATTACHED_TABS),
      shots: solveShots,
    },
    chat: {
      ...state.chat,
      entries: prunedChatEntriesReversed.reverse(),
      nextActions: state.chat.nextActions.slice(0, MAX_NEXT_ACTIONS),
      attachedTabs: state.chat.attachedTabs.slice(0, MAX_ATTACHED_TABS),
      shots: chatShots,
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
    solve?: Partial<SolveSessionState>;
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
    solve: patch.solve ? { ...base.solve, ...patch.solve } : base.solve,
    chat: patch.chat ? { ...base.chat, ...patch.chat } : base.chat,
    updatedAt: Date.now(),
  };
  const bounded = pruneTabSession(merged);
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
        if ((sessionGenerations.get(key) ?? 0) !== gen || sessionEpoch !== epoch || !(await isConsented())) {
          return;
        }
        // Quota fallback: keep all text history & drafts even if images overflowed.
        const latest = memorySessions.get(key) ?? merged;
        const textOnly = pruneTabSession(latest, 0);
        memorySessions.set(key, textOnly);
        await storage.set({ [key]: textOnly }).catch(() => {});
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
