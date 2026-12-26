// the wire between the three worlds: the service worker, the content script
// that owns the floating window, and the react ui inside its iframe.
//
// two channels, because they cross different boundaries:
//   * chrome.runtime messages — service worker <-> content script <-> ui.
//   * window.postMessage — ui <-> the content script hosting its iframe. the
//     ui is an extension page, so the page it floats over can read neither.

import type {
  AgentDomReply,
  AgentDomRequest,
  AgentPromptAnswer,
  AgentRunSnapshot,
} from './agent-protocol';
import type { AgentMode } from './agent-safety';
import type {
  AutofillPlan,
  AutofillResult,
  AutofillScope,
  DomSnapshot,
  UndoResult,
} from './autofill';
import type { GuidanceMark } from './guidance';
import type { Geometry } from './settings';
import type { PageGuardDecision } from './site-guard';
import type { Request } from './types';

/** the shortcuts and toolbar actions the ui reacts to. */
export type UiCommand = 'capture' | 'autofill' | 'autofill-page' | 'circle';

export const CIRCLE_ACTIONS = ['ask', 'csv', 'translate'] as const;
export type CircleAction = (typeof CIRCLE_ACTIONS)[number];

export function isCircleAction(value: unknown): value is CircleAction {
  return (
    typeof value === 'string' &&
    (CIRCLE_ACTIONS as readonly string[]).includes(value)
  );
}

export interface CircleRect {
  x: number;
  y: number;
  width: number;
  height: number;
  viewportWidth: number;
  viewportHeight: number;
}

export interface ActiveFieldReply {
  ok: boolean;
  text?: string;
  label?: string;
  error?: string;
}

/** compact metadata for another open browser tab (used by `@tab` context picker). */
export interface TabSummary {
  id: number;
  title: string;
  url: string;
  favIconUrl?: string;
}

/** sanitized readable text extracted from an open browser tab. */
export interface TabContext {
  tabId: number;
  title: string;
  url: string;
  text: string;
}

/** a passage the user right-clicked on the page. */
export interface Quote {
  text: string;
  pageTitle: string;
  pageUrl: string;
}

/**
 * work that arrived before the ui was listening — a shortcut pressed while the
 * window was shut, or a context-menu quote that opened it. the worker holds it
 * until the ui asks, so nothing is dropped in the gap.
 */
export interface Pending {
  commands: UiCommand[];
  quote?: Quote;
}

export interface PanelReadyReply extends Pending {
  authorized?: boolean;
  tabId?: number;
  /** persisted per-tab session bundled directly to avoid a second storage round-trip. */
  session?: unknown;
  /** build stamp of the running service worker, used to detect stale unpacked workers. */
  buildId?: string;
}

export interface ContentReadyReply {
  ok: boolean;
  open: boolean;
}

export const EMPTY_PENDING: Pending = { commands: [] };

export interface SuggestionStyle {
  overlayOpacity: number;
  tabToAccept: boolean;
  accent: string;
  useCdpFallback?: boolean;
  acceptShortcut?: string;
  dismissShortcut?: string;
}

export interface CdpInputRequest {
  op: 'fill' | 'click';
  x: number;
  y: number;
  value?: string;
}

export type TriggeredShortcutAction =
  | 'autofill'
  | 'autofillPage'
  | 'toggleWindow'
  | 'capture'
  | 'circleSelect'
  | 'undoAutofill';

export const VALID_SHORTCUT_ACTIONS: readonly TriggeredShortcutAction[] = [
  'autofill',
  'autofillPage',
  'toggleWindow',
  'capture',
  'circleSelect',
  'undoAutofill',
];

export function isValidShortcutAction(value: unknown): value is TriggeredShortcutAction {
  return (
    typeof value === 'string' &&
    (VALID_SHORTCUT_ACTIONS as readonly string[]).includes(value)
  );
}

export function isValidAutofillScope(value: unknown): value is AutofillScope {
  return value === 'viewport' || value === 'page';
}

export function isValidMountNonce(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
}

export function isValidCdpInputRequest(value: unknown): value is CdpInputRequest {
  if (typeof value !== 'object' || value === null) return false;
  const req = value as Partial<CdpInputRequest>;
  if (req.op !== 'fill' && req.op !== 'click') return false;
  if (typeof req.x !== 'number' || !Number.isFinite(req.x) || req.x < 0 || req.x > 20_000) {
    return false;
  }
  if (typeof req.y !== 'number' || !Number.isFinite(req.y) || req.y < 0 || req.y > 20_000) {
    return false;
  }
  if (req.value !== undefined && (typeof req.value !== 'string' || req.value.length > 2000)) {
    return false;
  }
  return true;
}

export function isValidCircleRect(value: unknown): value is CircleRect {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Partial<CircleRect>;
  return (
    typeof r.x === 'number' &&
    Number.isFinite(r.x) &&
    typeof r.y === 'number' &&
    Number.isFinite(r.y) &&
    typeof r.width === 'number' &&
    Number.isFinite(r.width) &&
    r.width > 0 &&
    typeof r.height === 'number' &&
    Number.isFinite(r.height) &&
    r.height > 0 &&
    typeof r.viewportWidth === 'number' &&
    Number.isFinite(r.viewportWidth) &&
    r.viewportWidth > 0 &&
    typeof r.viewportHeight === 'number' &&
    Number.isFinite(r.viewportHeight) &&
    r.viewportHeight > 0
  );
}

/** messages carried by chrome.runtime (never exposed to the host page). */
export type RuntimeMessage =
  // content script -> service worker
  | { type: 'content-ready' }
  | { type: 'register-panel-mount'; nonce: string }
  | { type: 'window-state'; open: boolean }
  | { type: 'cdp-trusted-input'; request: CdpInputRequest }
  | { type: 'autofill-applied'; result: AutofillResult; remainingPlan: AutofillPlan | null }
  | { type: 'suggestions-dismissed' }
  | { type: 'guidance-state'; count: number }
  | {
      type: 'circle-selected';
      rect: CircleRect;
      snappedText?: string;
      action?: CircleAction;
      csvText?: string;
    }
  | { type: 'circle-cancelled'; reason?: string }
  | { type: 'shortcut-triggered'; action: TriggeredShortcutAction }
  | { type: 'remote-suggestion-key'; action: 'accept' | 'dismiss' }
  | { type: 'frame-alive' }
  // ui -> service worker
  | { type: 'panel-ready'; mountNonce?: string }
  | { type: 'page-status' }
  | { type: 'capture-tab'; includeSnapshot?: boolean; snapshotScope?: AutofillScope }
  | { type: 'close-window' }
  | { type: 'open-chrome-shortcuts' }
  | { type: 'open-mic-permission' }
  | { type: 'voice-start'; sessionId: string; lang: string }
  | { type: 'voice-stop'; sessionId?: string }
  | { type: 'offscreen-voice-start'; sessionId: string; lang: string }
  | { type: 'offscreen-voice-stop'; sessionId?: string }
  | {
      type: 'voice-event';
      sessionId: string;
      event: 'start' | 'interim' | 'final' | 'error' | 'end';
      text?: string;
      errorCode?: string;
    }
  | { type: 'mic-permission-granted' }
  | { type: 'set-suggestions'; plan: AutofillPlan; style: SuggestionStyle; focusFirst?: boolean }
  | { type: 'update-suggestion-style'; style: SuggestionStyle }
  | { type: 'clear-suggestions' }
  | { type: 'set-guidance'; marks: GuidanceMark[]; accent: string }
  | { type: 'clear-guidance' }
  | { type: 'start-circle-select'; accent?: string }
  | { type: 'cancel-circle-select' }
  | { type: 'read-active-field' }
  | { type: 'replace-active-field'; value: string }
  | { type: 'list-tabs' }
  | { type: 'read-tab-context'; tabId?: number }
  | { type: 'apply-autofill'; plan: AutofillPlan; useCdpFallback?: boolean }
  | { type: 'undo-autofill'; applyId?: string }
  // ui -> service worker (autonomous browser agent)
  | { type: 'agent-start'; prompt: string; mode?: AgentMode; context?: string }
  | { type: 'agent-stop' }
  | { type: 'agent-steer'; text: string }
  | { type: 'agent-queue'; text: string }
  | { type: 'agent-queue-remove'; id: string }
  | { type: 'agent-queue-send-now'; id: string }
  | { type: 'agent-answer'; answer: AgentPromptAnswer }
  | { type: 'agent-compact' }
  | { type: 'agent-clear' }
  | { type: 'agent-state' }
  // service worker -> content script
  | { type: 'show-window' }
  | { type: 'hide-window' }
  | { type: 'toggle-window' }
  | { type: 'conceal-for-capture' }
  | { type: 'reveal-after-capture' }
  | { type: 'set-page-border'; state: 'on' | 'hidden' | 'off'; label?: string; color?: string }
  | { type: 'agent-dom'; request: AgentDomRequest }
  | { type: 'snapshot-page'; scope?: AutofillScope }
  | { type: 'read-page-context' }
  | { type: 'set-remote-suggestions'; active: boolean; style?: SuggestionStyle }
  | { type: 'accept-suggestions' }
  | { type: 'dismiss-suggestions' }
  | {
      type: 'autofill-status';
      text: string;
      tone: 'busy' | 'good' | 'bad';
      overlayOpacity: number;
      accent: string;
      enabled?: boolean;
    }
  // service worker -> ui
  | { type: 'agent-update'; tabId: number; snapshot: AgentRunSnapshot }
  | { type: 'agent-save-file'; tabId: number; filename: string; mimeType: string; content: string }
  | { type: 'agent-llm-proxy'; tabId: number; request: Omit<Request, 'signal'> }
  | { type: 'agent-llm-proxy-abort'; tabId: number }
  | {
      type: 'circle-captured';
      dataUrl: string;
      rect: CircleRect;
      snappedText?: string;
      action?: CircleAction;
      csvText?: string;
      snapshot?: DomSnapshot | null;
    }
  | { type: 'ui-poke' };

export type AgentStateReply =
  | { ok: true; snapshot: AgentRunSnapshot | null }
  | { ok: false; error: string };
export type AgentLlmProxyReply =
  | { ok: true; text: string }
  | { ok: false; error: string };
export type { AgentDomReply };

export type CaptureReply =
  | { ok: true; dataUrl: string; snapshot?: DomSnapshot | null }
  | { ok: false; error: string };
export type PageStatusReply =
  | { ok: true; url: string; title: string; decision: PageGuardDecision }
  | { ok: false; error: string };
export type SnapshotReply = { ok: true; snapshot: DomSnapshot } | { ok: false; error: string };
export type TabsListReply = { ok: true; tabs: TabSummary[] } | { ok: false; error: string };
export type TabContextReply = { ok: true; tab: TabContext } | { ok: false; error: string };
export type PageContextReply =
  | { ok: true; text: string; title: string; url: string }
  | { ok: false; error: string };
export type AckReply = { ok: boolean; error?: string; fallbackLocal?: boolean };
export type VoiceStartReply = {
  ok: boolean;
  error?: string;
  errorCode?: string;
  permState?: string;
  fallbackLocal?: boolean;
};
export type { AutofillResult, UndoResult };

export const LAST_AUTOFILL_CONTEXT_KEY = 'last-autofill-context';

export interface LastAutofillContext {
  url: string;
  scope: AutofillScope;
  mode: 'auto' | 'suggest';
  status: string;
  tone: 'good' | 'bad';
  summary: string;
  plan: AutofillPlan | null;
  at: number;
}

/** a tag on every postMessage, so stray page messages are ignored. */
export const FRAME_CHANNEL = 'tabwhisker/frame';

export type GestureMode = 'move' | 'resize';

/**
 * ui -> content script.
 *
 * the ui drives dragging itself and reports offsets, rather than handing the
 * job to the host at the start. it has to: a mouse pressed inside an iframe is
 * captured by that iframe for the whole drag, so the page around it never sees
 * the moves and cannot follow the pointer. offsets are in screen coordinates,
 * which mean the same thing on both sides of the frame boundary.
 */
export type FrameMessage =
  | { channel: typeof FRAME_CHANNEL; type: 'ready' }
  | { channel: typeof FRAME_CHANNEL; type: 'gesture-start'; mode: GestureMode }
  | { channel: typeof FRAME_CHANNEL; type: 'gesture-move'; dx: number; dy: number }
  | { channel: typeof FRAME_CHANNEL; type: 'gesture-end' }
  | { channel: typeof FRAME_CHANNEL; type: 'set-opacity'; opacity: number }
  | { channel: typeof FRAME_CHANNEL; type: 'close' };

/** content script -> ui. */
export type HostMessage = {
  channel: typeof FRAME_CHANNEL;
  type: 'geometry';
  geometry: Geometry;
  mountNonce?: string;
};

function isFiniteNum(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function onChannel(value: unknown): value is { channel: typeof FRAME_CHANNEL; type: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { channel?: unknown }).channel === FRAME_CHANNEL &&
    typeof (value as { type?: unknown }).type === 'string'
  );
}

export function isFrameMessage(value: unknown): value is FrameMessage {
  if (!onChannel(value)) return false;
  const msg = value as Record<string, unknown>;
  switch (msg.type) {
    case 'ready':
    case 'gesture-end':
    case 'close':
      return true;
    case 'gesture-start':
      return msg.mode === 'move' || msg.mode === 'resize';
    case 'gesture-move':
      return isFiniteNum(msg.dx) && isFiniteNum(msg.dy);
    case 'set-opacity':
      return isFiniteNum(msg.opacity);
    default:
      return false;
  }
}

export function isHostMessage(value: unknown): value is HostMessage {
  if (!onChannel(value)) return false;
  const msg = value as Record<string, unknown>;
  if (msg.type !== 'geometry') return false;
  const g = msg.geometry;
  if (typeof g !== 'object' || g === null) return false;
  const geom = g as Record<string, unknown>;
  if (
    !isFiniteNum(geom.x) ||
    !isFiniteNum(geom.y) ||
    !isFiniteNum(geom.width) ||
    !isFiniteNum(geom.height) ||
    !isFiniteNum(geom.opacity)
  ) {
    return false;
  }
  if (msg.mountNonce !== undefined && typeof msg.mountNonce !== 'string') return false;
  return true;
}

/** chrome's own pages refuse injection, and the store page is off limits too. */
export function isInjectable(url: string | undefined): boolean {
  if (!url) return false;
  const blocked = [
    'chrome://',
    'chrome-untrusted://',
    'devtools://',
    'edge://',
    'about:',
    'view-source:',
    'chrome-extension://',
  ];
  if (blocked.some((prefix) => url.startsWith(prefix))) return false;
  if (url.startsWith('https://chromewebstore.google.com/')) return false;
  if (url.startsWith('https://chrome.google.com/webstore')) return false;
  return url.startsWith('http://') || url.startsWith('https://') || url.startsWith('file://');
}

/** a short, human label for a page, used when quoting a selection into chat. */
export function describePage(title: string, url: string): string {
  const name = title.trim() || url;
  return name.length > 80 ? `${name.slice(0, 77)}…` : name;
}

/** adds work to the queue, keeping it small and free of repeats. */
export function queuePending(pending: Pending, addition: Partial<Pending>): Pending {
  const commands = [...pending.commands];
  for (const command of addition.commands ?? []) {
    // a second press of the same shortcut before the ui wakes up is one action.
    if (commands[commands.length - 1] !== command) commands.push(command);
  }
  const next: Pending = { commands: commands.slice(-4) };
  const quote = addition.quote ?? pending.quote;
  if (quote) next.quote = quote;
  return next;
}
