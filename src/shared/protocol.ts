// the wire between the three worlds: the service worker, the content script
// that owns the floating window, and the react ui inside its iframe.
//
// two channels, because they cross different boundaries:
//   * chrome.runtime messages — service worker <-> content script <-> ui.
//   * window.postMessage — ui <-> the content script hosting its iframe. the
//     ui is an extension page, so the page it floats over can read neither.

import type {
  AutofillPlan,
  AutofillResult,
  DomSnapshot,
  UndoResult,
} from './autofill';
import type { GuidanceMark } from './guidance';
import type { Geometry } from './settings';

/** the shortcuts and toolbar actions the ui reacts to. */
export type UiCommand = 'capture' | 'solve' | 'autofill' | 'circle' | 'reset';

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
  | 'toggleWindow'
  | 'solve'
  | 'capture'
  | 'circleSelect'
  | 'reset'
  | 'undoAutofill';

/** messages carried by chrome.runtime (never exposed to the host page). */
export type RuntimeMessage =
  // content script -> service worker
  | { type: 'window-state'; open: boolean }
  | { type: 'cdp-trusted-input'; request: CdpInputRequest }
  | { type: 'autofill-applied'; result: AutofillResult; remainingPlan: AutofillPlan | null }
  | { type: 'suggestions-dismissed' }
  | { type: 'guidance-state'; count: number }
  | { type: 'circle-selected'; rect: CircleRect; snappedText?: string }
  | { type: 'circle-cancelled'; reason?: string }
  | { type: 'shortcut-triggered'; action: TriggeredShortcutAction }
  // ui -> service worker
  | { type: 'panel-ready' }
  | { type: 'capture-tab'; includeSnapshot?: boolean }
  | { type: 'close-window' }
  | { type: 'open-chrome-shortcuts' }
  | { type: 'open-mic-permission' }
  | { type: 'set-suggestions'; plan: AutofillPlan; style: SuggestionStyle; focusFirst?: boolean }
  | { type: 'update-suggestion-style'; style: SuggestionStyle }
  | { type: 'clear-suggestions' }
  | { type: 'set-guidance'; marks: GuidanceMark[]; accent: string }
  | { type: 'clear-guidance' }
  | { type: 'start-circle-select'; accent?: string }
  | { type: 'cancel-circle-select' }
  | { type: 'read-active-field' }
  | { type: 'replace-active-field'; value: string }
  | { type: 'apply-autofill'; plan: AutofillPlan; useCdpFallback?: boolean }
  | { type: 'undo-autofill'; applyId?: string }
  // service worker -> content script
  | { type: 'show-window' }
  | { type: 'hide-window' }
  | { type: 'toggle-window' }
  | { type: 'conceal-for-capture' }
  | { type: 'reveal-after-capture' }
  | { type: 'snapshot-page' }
  | {
      type: 'autofill-status';
      text: string;
      tone: 'busy' | 'good' | 'bad';
      overlayOpacity: number;
      accent: string;
    }
  // service worker -> ui
  | {
      type: 'circle-captured';
      dataUrl: string;
      rect: CircleRect;
      snappedText?: string;
      snapshot?: DomSnapshot | null;
    }
  | { type: 'ui-poke' };

export type CaptureReply =
  | { ok: true; dataUrl: string; snapshot?: DomSnapshot | null }
  | { ok: false; error: string };
export type SnapshotReply = { ok: true; snapshot: DomSnapshot } | { ok: false; error: string };
export type AckReply = { ok: boolean; error?: string };
export type { AutofillResult, UndoResult };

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
export type HostMessage = { channel: typeof FRAME_CHANNEL; type: 'geometry'; geometry: Geometry };

function onChannel(value: unknown): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { channel?: unknown }).channel === FRAME_CHANNEL &&
    typeof (value as { type?: unknown }).type === 'string'
  );
}

export function isFrameMessage(value: unknown): value is FrameMessage {
  return onChannel(value);
}

export function isHostMessage(value: unknown): value is HostMessage {
  return onChannel(value);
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
