// Lazy Host Grotesk Variable font loader for page overlays.
// Fetches bytes from the background worker only when the first line or hint
// renders, then registers via FontFace so it works under strict page CSP with
// zero manifest changes. Falls back to system-ui until loaded.

import type { HostFontReply, RuntimeMessage } from '~/shared/protocol';

let loadAttempted = false;
let loadPromise: Promise<void> | null = null;

function base64ToBytes(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function ensureHostFontLoaded(): void {
  if (loadAttempted || loadPromise) return;
  if (typeof FontFace !== 'function' || typeof document === 'undefined' || !document.fonts) return;
  if (!chrome?.runtime?.id) return;

  loadAttempted = true;
  loadPromise = (async () => {
    try {
      const reply = (await chrome.runtime.sendMessage({
        type: 'get-host-font',
      } satisfies RuntimeMessage)) as HostFontReply | null;
      if (!reply?.ok || !reply.base64) return;
      const bytes = base64ToBytes(reply.base64);
      const face = new FontFace('Host', bytes, {
        weight: '300 800',
        style: 'normal',
        display: 'swap',
      });
      await face.load();
      document.fonts.add(face);
    } catch {
      // Keep system-ui fallback cleanly on restricted pages or test harnesses.
    } finally {
      loadPromise = null;
    }
  })();
}
