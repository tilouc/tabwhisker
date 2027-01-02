// the wire between the three worlds: the service worker, the content script
// that owns the floating window, and the react ui inside its iframe.
//
// two channels, because they cross different boundaries:
//   * chrome.runtime messages — service worker <-> content script <-> ui.
//   * window.postMessage — ui <-> the content script hosting its iframe. the
//     ui is an extension page, so the page it floats over can read neither.

import type { Geometry } from './settings';
import type { BlockedCategory, PageGuardDecision } from './site-guard';

/** sanitized readable text extracted from the window's active tab. */
export interface TabContext {
  tabId: number;
  title: string;
  url: string;
  text: string;
}

export interface PanelReadyReply {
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

export type TriggeredShortcutAction = 'toggleWindow';

export const VALID_SHORTCUT_ACTIONS: readonly TriggeredShortcutAction[] = ['toggleWindow'];

export function isValidShortcutAction(value: unknown): value is TriggeredShortcutAction {
  return (
    typeof value === 'string' &&
    (VALID_SHORTCUT_ACTIONS as readonly string[]).includes(value)
  );
}

export function isValidMountNonce(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{32}$/.test(value);
}

/** messages carried by chrome.runtime (never exposed to the host page). */
export type RuntimeMessage =
  // content script -> service worker
  | { type: 'content-ready' }
  | { type: 'register-panel-mount'; nonce: string }
  | { type: 'window-state'; open: boolean }
  | { type: 'shortcut-triggered'; action: TriggeredShortcutAction }
  | { type: 'get-host-font' }
  // ui -> service worker
  | { type: 'panel-ready'; mountNonce?: string }
  | { type: 'page-status' }
  | { type: 'close-window' }
  | { type: 'open-chrome-shortcuts' }
  | { type: 'read-tab-context' }
  | { type: 'withdraw-consent' }
  | { type: 'erase-everything' }
  // service worker -> content script
  | { type: 'show-window' }
  | { type: 'hide-window' }
  | { type: 'toggle-window' }
  | { type: 'read-page-context' };

export type PageStatusReply =
  | { ok: true; url: string; title: string; decision: PageGuardDecision }
  | { ok: false; error: string };
export type TabContextReply =
  | { ok: true; tab: TabContext }
  | { ok: false; error: string; blockedCategory?: BlockedCategory };
export type PageContextReply =
  | { ok: true; text: string; title: string; url: string }
  | { ok: false; error: string };
export type HostFontReply = { ok: true; base64: string } | { ok: false };
export type AckReply = { ok: boolean; error?: string };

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
  | { channel: typeof FRAME_CHANNEL; type: 'gesture-start'; mode: GestureMode; x: number; y: number }
  | { channel: typeof FRAME_CHANNEL; type: 'gesture-move'; dx: number; dy: number }
  | { channel: typeof FRAME_CHANNEL; type: 'gesture-end' }
  | { channel: typeof FRAME_CHANNEL; type: 'toggle-full-height' }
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
    case 'toggle-full-height':
    case 'close':
      return true;
    case 'gesture-start':
      return (
        (msg.mode === 'move' || msg.mode === 'resize') &&
        isFiniteNum(msg.x) &&
        isFiniteNum(msg.y)
      );
    case 'gesture-move':
      return isFiniteNum(msg.dx) && isFiniteNum(msg.dy);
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
