// Headless offscreen document microphone runner for Chrome MV3.
//
// Runs Web Speech API (`SpeechRecognition` / `webkitSpeechRecognition`) inside
// the extension's own top-level `chrome-extension://<id>/panel.html?offscreen=mic`
// document so voice dictation works on EVERY website — even sites with strict
// `Permissions-Policy: microphone=()` headers or dynamic web-accessible iframe URLs.

import type { AckReply, RuntimeMessage, VoiceStartReply } from '~/shared/protocol';

interface SpeechRecognitionEventLike {
  results: {
    length: number;
    [index: number]: { isFinal: boolean; 0?: { transcript?: string } };
  };
}

interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

type SpeechCtor = new () => SpeechRecognitionLike;

function getSpeechCtor(): SpeechCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechCtor;
    webkitSpeechRecognition?: SpeechCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function emit(
  sessionId: string,
  event: 'start' | 'interim' | 'final' | 'error' | 'end',
  extra?: { text?: string; errorCode?: string },
): void {
  chrome.runtime
    .sendMessage({
      type: 'voice-event',
      sessionId,
      event,
      ...(extra?.text !== undefined ? { text: extra.text } : {}),
      ...(extra?.errorCode !== undefined ? { errorCode: extra.errorCode } : {}),
    } satisfies RuntimeMessage)
    .catch(() => {});
}

let activeRec: SpeechRecognitionLike | null = null;
let activeSessionId: string | null = null;

const STARTUP_SETTLE_MS = 450;

function joinTranscriptChunks(chunks: string[]): string {
  return chunks
    .map((part) => part.trim())
    .filter(Boolean)
    .join(' ')
    .trim();
}

async function startSession(sessionId: string, lang: string): Promise<VoiceStartReply> {
  if (activeRec) {
    try {
      activeRec.abort();
    } catch {
      // ignore
    }
    activeRec = null;
    activeSessionId = null;
  }

  const Ctor = getSpeechCtor();
  if (!Ctor) {
    return { ok: false, errorCode: 'unsupported' };
  }

  // Offscreen documents cannot display a native permission prompt; fail fast
  // with `not-allowed` when the extension origin does not yet have mic permission
  // so the UI immediately guides the user to the 1-click permission tab.
  let permState = 'unknown';
  try {
    if (navigator.permissions?.query) {
      const status = await navigator.permissions.query({
        name: 'microphone' as PermissionName,
      });
      permState = status.state;
      if (status.state !== 'granted') {
        return { ok: false, errorCode: 'not-allowed', permState };
      }
    }
  } catch {
    // permissions.query may not support 'microphone' in some builds; let rec.start() decide.
  }

  return await new Promise<VoiceStartReply>((resolve) => {
    let settled = false;
    const settle = (reply: VoiceStartReply) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(settleTimer);
      resolve(reply);
    };

    let finalText = '';
    let latestText = '';
    const rec = new Ctor();
    rec.lang = lang || navigator.language || 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    const settleTimer = window.setTimeout(() => {
      if (activeSessionId === sessionId) {
        settle({ ok: true });
      }
    }, STARTUP_SETTLE_MS);

    rec.onstart = () => {
      if (activeSessionId !== sessionId) return;
      settle({ ok: true });
      emit(sessionId, 'start');
    };

    rec.onresult = (event) => {
      if (activeSessionId !== sessionId) return;
      const finals: string[] = [];
      const live: string[] = [];
      for (let i = 0; i < event.results.length; i += 1) {
        const chunk = event.results[i]?.[0]?.transcript ?? '';
        if (event.results[i]?.isFinal) finals.push(chunk);
        else live.push(chunk);
      }
      finalText = joinTranscriptChunks(finals);
      const combined = joinTranscriptChunks([finalText, ...live]);
      latestText = combined;
      if (combined) {
        settle({ ok: true });
        emit(sessionId, 'interim', { text: combined });
      }
    };

    rec.onerror = (event) => {
      if (activeSessionId !== sessionId) return;
      const code = event?.error ?? 'unknown';
      if (!settled) {
        activeRec = null;
        activeSessionId = null;
        settle({ ok: false, errorCode: code, permState });
        return;
      }
      emit(sessionId, 'error', { errorCode: code });
    };

    rec.onend = () => {
      const stillActive = activeSessionId === sessionId;
      if (stillActive) {
        activeRec = null;
        activeSessionId = null;
        if (!settled) {
          settle({ ok: false, errorCode: 'aborted', permState });
          return;
        }
        const committed = (finalText || latestText).trim();
        if (committed) {
          emit(sessionId, 'final', { text: committed });
        }
        emit(sessionId, 'end');
      }
    };

    activeRec = rec;
    activeSessionId = sessionId;
    try {
      rec.start();
    } catch (err) {
      activeRec = null;
      activeSessionId = null;
      const msg = err instanceof Error ? err.message : 'start-failed';
      settle({ ok: false, errorCode: msg, permState });
    }
  });
}

export function bootOffscreenMic(): void {
  chrome.runtime.onMessage.addListener((rawMessage: unknown, _sender, sendResponse) => {
    if (!rawMessage || typeof rawMessage !== 'object') return false;
    const message = rawMessage as RuntimeMessage;

    if (message.type === 'offscreen-voice-start') {
      void startSession(message.sessionId, message.lang).then((reply) => {
        sendResponse(reply);
      });
      return true;
    }

    if (message.type === 'offscreen-voice-stop') {
      if (activeRec && (!message.sessionId || activeSessionId === message.sessionId)) {
        try {
          activeRec.stop();
        } catch {
          // ignore
        }
      }
      sendResponse({ ok: true } satisfies AckReply);
      return false;
    }

    return false;
  });
}
