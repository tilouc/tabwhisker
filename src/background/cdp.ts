// opt-in trusted-input fallback using chrome.debugger (CDP).
//
// chrome mv3 does not allow `debugger` inside `optional_permissions`, so it is
// declared in `permissions` but strictly gated behind the user's explicit
// `trustedInputCdp` toggle (off by default). attaches strictly for the single
// action when standard DOM input fails and always detaches in finally so the
// browser debugging bar never lingers.

import { MAX_AUTOFILL_VALUE_CHARS } from '~/shared/autofill';
import { isValidCdpInputRequest, type AckReply, type CdpInputRequest } from '~/shared/protocol';
import { coerceSettings, SETTINGS_KEY } from '~/shared/settings';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function isMacPlatform(): boolean {
  const nav = globalThis.navigator as { userAgentData?: { platform?: string }; platform?: string } | undefined;
  const platform = nav?.userAgentData?.platform ?? nav?.platform ?? '';
  return /mac/i.test(platform);
}

async function isTrustedCdpEnabled(): Promise<boolean> {
  if (typeof chrome.debugger?.attach !== 'function') return false;
  try {
    const stored = await chrome.storage.local.get(SETTINGS_KEY);
    return coerceSettings(stored[SETTINGS_KEY]).trustedInputCdp === true;
  } catch {
    return false;
  }
}

export async function runCdpTrustedInput(
  tabId: number,
  request: CdpInputRequest,
): Promise<AckReply> {
  if (!isValidCdpInputRequest(request)) {
    return { ok: false, error: 'invalid cdp input request.' };
  }
  if (!(await isTrustedCdpEnabled())) {
    return { ok: false, error: 'trusted input engine (cdp) is disabled in settings.' };
  }

  const target: chrome.debugger.Debuggee = { tabId };
  let attached = false;
  try {
    await chrome.debugger.attach(target, '1.3');
    attached = true;

    const x = Math.max(0, Math.round(request.x));
    const y = Math.max(0, Math.round(request.y));

    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
      type: 'mousePressed',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });
    await chrome.debugger.sendCommand(target, 'Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x,
      y,
      button: 'left',
      clickCount: 1,
    });

    if (request.op === 'fill') {
      await delay(30);
      // select existing contents (Cmd+A on macOS, Ctrl+A elsewhere), then replace.
      const selectAllModifier = isMacPlatform() ? 4 : 2;
      await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', {
        type: 'keyDown',
        modifiers: selectAllModifier,
        key: 'a',
        code: 'KeyA',
        windowsVirtualKeyCode: 65,
      });
      await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', {
        type: 'keyUp',
        modifiers: selectAllModifier,
        key: 'a',
        code: 'KeyA',
        windowsVirtualKeyCode: 65,
      });
      await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: 'Backspace',
        code: 'Backspace',
        windowsVirtualKeyCode: 8,
      });
      await chrome.debugger.sendCommand(target, 'Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: 'Backspace',
        code: 'Backspace',
        windowsVirtualKeyCode: 8,
      });

      const text = (request.value ?? '').slice(0, MAX_AUTOFILL_VALUE_CHARS);
      if (text.length > 0) {
        await chrome.debugger.sendCommand(target, 'Input.insertText', { text });
      }
    }

    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message.toLowerCase() : 'cdp input failed.',
    };
  } finally {
    if (attached) {
      await chrome.debugger.detach(target).catch(() => {});
    }
  }
}
