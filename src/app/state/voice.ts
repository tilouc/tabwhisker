// Hybrid click-to-dictate & hold-to-speak voice input for Tabwhisker.
//
// Runs Web Speech API inside Chrome's top-level MV3 offscreen document
// (`panel.html?offscreen=mic`) so microphone input works reliably on EVERY
// website (even sites with strict `Permissions-Policy: microphone=()` headers
// or dynamic iframe URLs), with automatic fallback to in-window SpeechRecognition
// outside Chrome MV3. Supports BOTH quick-click toggle and press-and-hold!

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { t, type UiLanguage } from '~/shared/i18n';
import type { RuntimeMessage, VoiceStartReply } from '~/shared/protocol';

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

const HOLD_THRESHOLD_MS = 380;
const TAP_SILENCE_STOP_MS = 2600;
let sessionSeq = 0;

const SPEECH_LANG_MAP: Record<string, string> = {
  english: 'en-US',
  en: 'en-US',
  french: 'fr-FR',
  français: 'fr-FR',
  fr: 'fr-FR',
  spanish: 'es-ES',
  español: 'es-ES',
  es: 'es-ES',
  german: 'de-DE',
  deutsch: 'de-DE',
  de: 'de-DE',
  italian: 'it-IT',
  italiano: 'it-IT',
  it: 'it-IT',
  portuguese: 'pt-BR',
  português: 'pt-BR',
  pt: 'pt-BR',
  japanese: 'ja-JP',
  ja: 'ja-JP',
  korean: 'ko-KR',
  ko: 'ko-KR',
  chinese: 'zh-CN',
  zh: 'zh-CN',
};

export function resolveSpeechLang(replyLanguage?: string, uiLanguage?: UiLanguage): string {
  const cleanReply = replyLanguage?.trim().toLowerCase() ?? '';
  if (cleanReply && cleanReply !== 'auto') {
    return SPEECH_LANG_MAP[cleanReply] ?? replyLanguage!.trim();
  }
  if (typeof navigator !== 'undefined' && navigator.language) {
    return navigator.language;
  }
  if (uiLanguage && SPEECH_LANG_MAP[uiLanguage]) {
    return SPEECH_LANG_MAP[uiLanguage]!;
  }
  return 'en-US';
}

export function mergeVoiceText(base: string, spoken: string): string {
  const left = base.trimEnd();
  const right = spoken.trim();
  if (!right) return left;
  if (!left) return right;
  return `${left} ${right}`;
}

function getSpeechCtor(): SpeechCtor | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechCtor;
    webkitSpeechRecognition?: SpeechCtor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

export interface VoiceButtonHandlers {
  onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLButtonElement>) => void;
  onPointerCancel: () => void;
  onKeyDown: (event: ReactKeyboardEvent<HTMLButtonElement>) => void;
}

export interface VoiceState {
  supported: boolean;
  listening: boolean;
  error: string | null;
  needsMicPermission: boolean;
  start(): void;
  stop(): void;
  toggle(): void;
  requestMicAccess(): void;
  clearError(): void;
  buttonHandlers: VoiceButtonHandlers;
}

export function useVoiceInput(options: {
  onTranscript?: (text: string) => void;
  onFinal?: (text: string) => void;
  getCurrentText?: () => string;
  lang?: string;
  uiLanguage?: UiLanguage;
}): VoiceState {
  const supported = Boolean(getSpeechCtor()) || typeof chrome?.runtime?.sendMessage === 'function';
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsMicPermission, setNeedsMicPermission] = useState(false);

  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const modeRef = useRef<'none' | 'offscreen' | 'local'>('none');
  const sessionIdRef = useRef<string | null>(null);
  const listeningRef = useRef(false);
  const needsPermRef = useRef(false);
  const autoOpenedPermRef = useRef(false);
  const baseTextRef = useRef('');
  const finalRef = useRef('');
  const latestRef = useRef('');
  const pressStartAtRef = useRef(0);
  const stopOnReleaseRef = useRef(false);
  const isTapModeRef = useRef(false);
  const silenceTimerRef = useRef<number | null>(null);
  const cbRef = useRef(options);
  cbRef.current = options;

  const setListeningState = useCallback((next: boolean) => {
    listeningRef.current = next;
    setListening(next);
  }, []);

  const clearSilenceTimer = useCallback(() => {
    if (silenceTimerRef.current !== null) {
      window.clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  }, []);

  const requestMicAccess = useCallback(() => {
    chrome.runtime
      .sendMessage({ type: 'open-mic-permission' } satisfies RuntimeMessage)
      .catch(() => {});
  }, []);

  const stop = useCallback(() => {
    clearSilenceTimer();
    isTapModeRef.current = false;
    if (modeRef.current === 'offscreen' && sessionIdRef.current) {
      const sid = sessionIdRef.current;
      chrome.runtime
        .sendMessage({ type: 'voice-stop', sessionId: sid } satisfies RuntimeMessage)
        .catch(() => {});
      return;
    }
    try {
      recRef.current?.stop();
    } catch {
      // ignore if already stopped
    }
  }, [clearSilenceTimer]);

  const armTapSilenceTimer = useCallback(() => {
    clearSilenceTimer();
    if (!isTapModeRef.current) return;
    silenceTimerRef.current = window.setTimeout(() => {
      silenceTimerRef.current = null;
      if (listeningRef.current && isTapModeRef.current) {
        stop();
      }
    }, TAP_SILENCE_STOP_MS);
  }, [clearSilenceTimer, stop]);

  const handleVoiceError = useCallback(
    (code: string, autoPromptPermission = true) => {
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        needsPermRef.current = true;
        setNeedsMicPermission(true);
        setError(t(cbRef.current.uiLanguage, 'voice.micNeeded'));
        if (autoPromptPermission && !autoOpenedPermRef.current) {
          autoOpenedPermRef.current = true;
          requestMicAccess();
        }
      } else if (code === 'unsupported') {
        setError(t(cbRef.current.uiLanguage, 'voice.unsupported'));
      } else if (code === 'no-speech') {
        setError(t(cbRef.current.uiLanguage, 'voice.noSpeech'));
      } else if (code !== 'aborted') {
        setError(t(cbRef.current.uiLanguage, 'voice.error', { code }));
      }
    },
    [requestMicAccess],
  );

  const startOffscreenRecognition = useCallback(
    (speechLang: string, sid: string) => {
      if (sessionIdRef.current !== sid) return;
      if (typeof chrome?.runtime?.sendMessage !== 'function') {
        sessionIdRef.current = null;
        modeRef.current = 'none';
        isTapModeRef.current = false;
        setListeningState(false);
        setError(t(cbRef.current.uiLanguage, 'voice.unsupported'));
        return;
      }

      modeRef.current = 'offscreen';
      setListeningState(true);
      void chrome.runtime
        .sendMessage({
          type: 'voice-start',
          sessionId: sid,
          lang: speechLang,
        } satisfies RuntimeMessage)
        .then((reply) => {
          if (sessionIdRef.current !== sid) return;
          const res = reply as VoiceStartReply | undefined;
          if (res?.ok) return;
          clearSilenceTimer();
          sessionIdRef.current = null;
          modeRef.current = 'none';
          isTapModeRef.current = false;
          setListeningState(false);
          const code = res?.errorCode ?? (res?.fallbackLocal ? 'unsupported' : 'start-failed');
          if (code === 'not-allowed' || code === 'service-not-allowed') {
            handleVoiceError(code, res?.permState !== 'granted');
          } else {
            handleVoiceError(code, false);
          }
        })
        .catch(() => {
          if (sessionIdRef.current !== sid) return;
          clearSilenceTimer();
          sessionIdRef.current = null;
          modeRef.current = 'none';
          isTapModeRef.current = false;
          setListeningState(false);
          setError(t(cbRef.current.uiLanguage, 'voice.startFailed'));
        });
    },
    [clearSilenceTimer, handleVoiceError, setListeningState],
  );

  const startLocalRecognition = useCallback(
    (speechLang: string, sid: string, allowOffscreenFallback = true) => {
      const Ctor = getSpeechCtor();
      if (!Ctor) {
        if (allowOffscreenFallback && typeof chrome?.runtime?.sendMessage === 'function') {
          startOffscreenRecognition(speechLang, sid);
          return;
        }
        sessionIdRef.current = null;
        modeRef.current = 'none';
        setListeningState(false);
        setError(t(cbRef.current.uiLanguage, 'voice.unsupported'));
        return;
      }

      if (recRef.current) {
        try {
          recRef.current.abort();
        } catch {
          // ignore
        }
        recRef.current = null;
      }

      let hasResult = false;
      let fallbackTriggered = false;
      modeRef.current = 'local';
      const rec = new Ctor();
      rec.lang = speechLang;
      rec.continuous = true;
      rec.interimResults = true;
      rec.maxAlternatives = 1;

      rec.onstart = () => {
        if (sessionIdRef.current !== sid || fallbackTriggered) return;
        setListeningState(true);
      };

      rec.onresult = (event) => {
        if (sessionIdRef.current !== sid || fallbackTriggered) return;
        hasResult = true;
        const finals: string[] = [];
        const live: string[] = [];
        for (let i = 0; i < event.results.length; i += 1) {
          const chunk = event.results[i]?.[0]?.transcript ?? '';
          if (event.results[i]?.isFinal) finals.push(chunk);
          else live.push(chunk);
        }
        finalRef.current = finals.map((s) => s.trim()).filter(Boolean).join(' ').trim();
        const combined = [...finals, ...live]
          .map((s) => s.trim())
          .filter(Boolean)
          .join(' ')
          .trim();
        latestRef.current = combined;
        if (combined) {
          cbRef.current.onTranscript?.(mergeVoiceText(baseTextRef.current, combined));
          if (finalRef.current) armTapSilenceTimer();
        }
      };

      rec.onerror = (event) => {
        if (sessionIdRef.current !== sid || fallbackTriggered) return;
        const code = event?.error ?? 'unknown';
        if (
          allowOffscreenFallback &&
          !hasResult &&
          typeof chrome?.runtime?.sendMessage === 'function' &&
          (code === 'not-allowed' || code === 'service-not-allowed' || code === 'audio-capture')
        ) {
          fallbackTriggered = true;
          recRef.current = null;
          modeRef.current = 'none';
          try {
            rec.abort();
          } catch {
            // ignore
          }
          startOffscreenRecognition(speechLang, sid);
          return;
        }
        handleVoiceError(code);
      };

      rec.onend = () => {
        if (fallbackTriggered || sessionIdRef.current !== sid) return;
        clearSilenceTimer();
        recRef.current = null;
        sessionIdRef.current = null;
        modeRef.current = 'none';
        isTapModeRef.current = false;
        setListeningState(false);
        const committed = (finalRef.current || latestRef.current).trim();
        if (committed) {
          cbRef.current.onFinal?.(mergeVoiceText(baseTextRef.current, committed));
        }
      };

      recRef.current = rec;
      setListeningState(true);
      try {
        rec.start();
      } catch (err) {
        recRef.current = null;
        if (allowOffscreenFallback && typeof chrome?.runtime?.sendMessage === 'function') {
          fallbackTriggered = true;
          modeRef.current = 'none';
          startOffscreenRecognition(speechLang, sid);
          return;
        }
        sessionIdRef.current = null;
        modeRef.current = 'none';
        setListeningState(false);
        setError(
          err instanceof Error ? err.message : t(cbRef.current.uiLanguage, 'voice.startFailed'),
        );
      }
    },
    [armTapSilenceTimer, clearSilenceTimer, handleVoiceError, setListeningState, startOffscreenRecognition],
  );

  const start = useCallback(() => {
    clearSilenceTimer();
    setError(null);
    needsPermRef.current = false;
    setNeedsMicPermission(false);
    finalRef.current = '';
    latestRef.current = '';
    baseTextRef.current = cbRef.current.getCurrentText?.() ?? '';

    const speechLang = resolveSpeechLang(cbRef.current.lang, cbRef.current.uiLanguage);
    const sid = `v-${Date.now().toString(36)}-${(sessionSeq += 1)}`;
    sessionIdRef.current = sid;

    // Run Web Speech API synchronously inside the active user gesture first so
    // Chrome honors iframe microphone activation; if blocked by host page policy
    // or missing frame grant, fall back seamlessly to the top-level offscreen mic.
    if (getSpeechCtor()) {
      startLocalRecognition(speechLang, sid, true);
      return;
    }

    startOffscreenRecognition(speechLang, sid);
  }, [clearSilenceTimer, startLocalRecognition, startOffscreenRecognition]);

  const toggle = useCallback(() => {
    if (listeningRef.current) {
      stop();
    } else if (needsPermRef.current) {
      requestMicAccess();
    } else {
      isTapModeRef.current = true;
      start();
    }
  }, [requestMicAccess, start, stop]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0) return;
      if (needsPermRef.current) {
        requestMicAccess();
        return;
      }
      if (listeningRef.current) {
        stopOnReleaseRef.current = true;
        return;
      }
      stopOnReleaseRef.current = false;
      isTapModeRef.current = false;
      pressStartAtRef.current = Date.now();
      try {
        event.currentTarget.setPointerCapture(event.pointerId);
      } catch {
        // ignore if unsupported
      }
      start();
    },
    [requestMicAccess, start],
  );

  const onPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLButtonElement>) => {
      try {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
      } catch {
        // ignore
      }
      if (stopOnReleaseRef.current) {
        stopOnReleaseRef.current = false;
        stop();
        return;
      }
      if (!listeningRef.current) return;
      const heldMs = Date.now() - pressStartAtRef.current;
      if (heldMs >= HOLD_THRESHOLD_MS) {
        // Hold-to-talk: releasing stops and commits dictation immediately.
        stop();
      } else {
        // Quick click: stay listening in tap-to-talk mode until silence or second click!
        isTapModeRef.current = true;
        if (finalRef.current || latestRef.current) {
          armTapSilenceTimer();
        }
      }
    },
    [armTapSilenceTimer, stop],
  );

  const onPointerCancel = useCallback(() => {
    stopOnReleaseRef.current = false;
    if (!listeningRef.current) return;
    const heldMs = Date.now() - pressStartAtRef.current;
    if (heldMs < HOLD_THRESHOLD_MS) {
      // Browser permission dialogs or focus changes right after tap fire pointercancel;
      // keep tap-to-talk listening instead of aborting recognition.
      isTapModeRef.current = true;
      return;
    }
    if (!isTapModeRef.current) {
      stop();
    }
  }, [stop]);

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        toggle();
      }
    },
    [toggle],
  );

  // Listen for offscreen voice events and mic permission confirmation.
  useEffect(() => {
    if (typeof chrome?.runtime?.onMessage?.addListener !== 'function') return;
    const onMessage = (rawMessage: unknown): undefined => {
      if (!rawMessage || typeof rawMessage !== 'object') return undefined;
      const message = rawMessage as RuntimeMessage;

      if (message.type === 'mic-permission-granted') {
        needsPermRef.current = false;
        autoOpenedPermRef.current = false;
        setNeedsMicPermission(false);
        setError(null);
        return undefined;
      }

      if (message.type === 'voice-event' && message.sessionId === sessionIdRef.current) {
        if (message.event === 'start') {
          setListeningState(true);
        } else if (message.event === 'interim' && typeof message.text === 'string') {
          latestRef.current = message.text;
          cbRef.current.onTranscript?.(mergeVoiceText(baseTextRef.current, message.text));
          armTapSilenceTimer();
        } else if (message.event === 'final' && typeof message.text === 'string') {
          finalRef.current = message.text;
          latestRef.current = message.text;
          cbRef.current.onFinal?.(mergeVoiceText(baseTextRef.current, message.text));
        } else if (message.event === 'error') {
          handleVoiceError(message.errorCode ?? 'unknown');
        } else if (message.event === 'end') {
          clearSilenceTimer();
          sessionIdRef.current = null;
          modeRef.current = 'none';
          isTapModeRef.current = false;
          setListeningState(false);
        }
      }
      return undefined;
    };
    chrome.runtime.onMessage.addListener(onMessage);
    return () => chrome.runtime.onMessage.removeListener(onMessage);
  }, [armTapSilenceTimer, clearSilenceTimer, handleVoiceError, setListeningState]);

  useEffect(
    () => () => {
      clearSilenceTimer();
      if (modeRef.current === 'offscreen' && sessionIdRef.current) {
        chrome.runtime
          .sendMessage({
            type: 'voice-stop',
            sessionId: sessionIdRef.current,
          } satisfies RuntimeMessage)
          .catch(() => {});
      }
      try {
        recRef.current?.abort();
      } catch {
        // ignore
      }
      recRef.current = null;
      sessionIdRef.current = null;
    },
    [clearSilenceTimer],
  );

  return {
    supported,
    listening,
    error,
    needsMicPermission,
    start,
    stop,
    toggle,
    requestMicAccess,
    clearError: () => {
      setError(null);
      needsPermRef.current = false;
      setNeedsMicPermission(false);
    },
    buttonHandlers: {
      onPointerDown,
      onPointerUp,
      onPointerCancel,
      onKeyDown,
    },
  };
}
