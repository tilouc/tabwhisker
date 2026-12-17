// Shared helpers used across the Agent and Chat tabs so panel utilities
// stay defined once instead of copy-pasted across large components.

import type { Shot } from '~/app/state/shots';
import type { AutofillScope, DomSnapshot } from '~/shared/autofill';
import type { RuntimeMessage, SnapshotReply } from '~/shared/protocol';
import type { PersistedQueuedShot } from '~/shared/tab-session';

export function toPersistedShots(items: Shot[]): PersistedQueuedShot[] {
  return items.map((s) => ({
    id: s.id,
    dataUrl: s.dataUrl,
    base64: s.base64,
    ...(s.somBase64 ? { somBase64: s.somBase64 } : {}),
    bytes: s.bytes,
    ...(s.cropped ? { cropped: true } : {}),
    ...(s.snappedText ? { snappedText: s.snappedText } : {}),
  }));
}

export function samePageUrl(a: string, b: string): boolean {
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    return ua.origin === ub.origin && ua.pathname === ub.pathname;
  } catch {
    return a === b;
  }
}

export async function fetchLiveSnapshot(
  scope: AutofillScope = 'viewport',
): Promise<DomSnapshot | null> {
  try {
    const reply = (await chrome.runtime.sendMessage({
      type: 'snapshot-page',
      scope,
    } satisfies RuntimeMessage)) as SnapshotReply | undefined;
    return reply?.ok ? reply.snapshot : null;
  } catch {
    return null;
  }
}

export function triggerDownload(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1200);
}
