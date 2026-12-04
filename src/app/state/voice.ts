// Push-to-Talk & click-to-dictate voice input using Chrome's local Web Speech API.
// handles iframe microphone permission quirks cleanly by exposing `requestMicAccess()`
// which opens `panel.html?mic=1` so Chrome can display its native permission prompt.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { RuntimeMessage } from '~/shared/protocol';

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
}

export function useVoiceInput(options: {
  onTranscript?: (text: string) => void;
  onFinal?: (text: string) => void;
  lang?: string;
}): VoiceState {
  const supported = Boolean(getSpeechCtor());
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsMicPermission, setNeedsMicPermission] = useState(false);

  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const finalRef = useRef('');
  const latestRef = useRef('');
  const cbRef = useRef(options);
  cbRef.current = options;

  const stop = useCallback(() => {
    try {
      recRef.current?.stop();
    } catch {
      // ignore if already stopped
    }
  }, []);

  const start = useCallback(() => {
    const Ctor = getSpeechCtor();
    if (!Ctor) {
      setError('voice input is not supported in this browser.');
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

    setError(null);
    setNeedsMicPermission(false);
    finalRef.current = '';
    latestRef.current = '';

    const rec = new Ctor();
    rec.lang = cbRef.current.lang || navigator.language || 'en-US';
    rec.continuous = false;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onstart = () => setListening(true);

    rec.onresult = (event) => {
      let finals = '';
      let live = '';
      for (let i = 0; i < event.results.length; i += 1) {
        const chunk = event.results[i]?.[0]?.transcript ?? '';
        if (event.results[i]?.isFinal) finals += chunk;
        else live += chunk;
      }
      finalRef.current = finals.trim();
      const combined = [finals.trim(), live.trim()].filter(Boolean).join(' ').trim();
      latestRef.current = combined;
      if (combined) cbRef.current.onTranscript?.(combined);
    };

    rec.onerror = (event) => {
      const code = event?.error ?? 'unknown';
      if (code === 'not-allowed' || code === 'service-not-allowed') {
        setNeedsMicPermission(true);
        setError('microphone access needed — click allow mic once to enable push-to-talk.');
      } else if (code === 'no-speech') {
        setError('no speech heard — hold mic and speak.');
      } else if (code !== 'aborted') {
        setError(`voice error (${code}).`);
      }
    };

    rec.onend = () => {
      recRef.current = null;
      setListening(false);
      const committed = (finalRef.current || latestRef.current).trim();
      if (committed) cbRef.current.onFinal?.(committed);
    };

    recRef.current = rec;
    try {
      rec.start();
    } catch (err) {
      recRef.current = null;
      setListening(false);
      setError(err instanceof Error ? err.message : 'could not start microphone.');
    }
  }, []);

  const toggle = useCallback(() => {
    if (listening) stop();
    else start();
  }, [listening, start, stop]);

  const requestMicAccess = useCallback(() => {
    chrome.runtime
      .sendMessage({ type: 'open-mic-permission' } satisfies RuntimeMessage)
      .catch(() => {});
  }, []);

  useEffect(
    () => () => {
      try {
        recRef.current?.abort();
      } catch {
        // ignore
      }
      recRef.current = null;
    },
    [],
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
      setNeedsMicPermission(false);
    },
  };
}
