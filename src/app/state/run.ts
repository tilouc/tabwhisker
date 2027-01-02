// one streaming request, as react state.
//
// deltas arrive far faster than a person can read, so they are gathered in a
// ref and flushed once per animation frame. without that, a long answer turns
// into thousands of renders and the window stutters.

import { useCallback, useEffect, useRef, useState } from 'react';
import { keyFor, modelFor } from '~/llm/models';
import type { Keys, Settings } from '~/shared/settings';
import type { Turn } from '~/shared/types';

export type RunStatus = 'idle' | 'running' | 'done' | 'error';

export interface RunState {
  status: RunStatus;
  reasoning: string;
  text: string;
  error: string | null;
}

export interface RunResult {
  text: string;
  reasoning: string;
}

const EMPTY: RunState = {
  status: 'idle',
  reasoning: '',
  text: '',
  error: null,
};

export interface StartOptions {
  system: string;
  turns: Turn[];
  settings: Settings;
  keys: Keys;
  /** called once with the finished result, if any text arrived without error. */
  onFinish?(result: RunResult): void;
}

export interface Run extends RunState {
  start(options: StartOptions): Promise<void>;
  stop(): void;
  reset(): void;
  clearLive(): void;
}

/** coalesce subsequent stream ticks (~22 FPS) after flushing the first token immediately. */
const STREAM_FLUSH_INTERVAL_MS = 45;

export function useRun(): Run {
  const [state, setState] = useState<RunState>(EMPTY);
  const buffer = useRef({ reasoning: '', text: '' });
  const frame = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastFlushAt = useRef(0);
  const abort = useRef<AbortController | null>(null);
  const live = useRef(true);
  // monotonic token prevents an unwinding/aborted stream from clobbering a newer run.
  const runId = useRef(0);

  useEffect(
    () => () => {
      live.current = false;
      runId.current += 1;
      abort.current?.abort();
      if (timer.current !== null) clearTimeout(timer.current);
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  const cancelFrame = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      frame.current = null;
    }
  }, []);

  const flush = useCallback(() => {
    timer.current = null;
    frame.current = null;
    if (!live.current) return;
    lastFlushAt.current = performance.now();
    const { reasoning, text } = buffer.current;
    setState((current) => ({ ...current, reasoning, text }));
  }, []);

  const schedule = useCallback(() => {
    if (frame.current !== null || timer.current !== null) return;
    const elapsed = performance.now() - lastFlushAt.current;
    if (lastFlushAt.current === 0 || elapsed >= STREAM_FLUSH_INTERVAL_MS) {
      frame.current = requestAnimationFrame(flush);
    } else {
      timer.current = setTimeout(() => {
        timer.current = null;
        if (!live.current) return;
        frame.current = requestAnimationFrame(flush);
      }, STREAM_FLUSH_INTERVAL_MS - elapsed);
    }
  }, [flush]);

  const stop = useCallback(() => {
    runId.current += 1;
    cancelFrame();
    abort.current?.abort();
    abort.current = null;
    setState((current) => (current.status === 'running' ? { ...current, status: 'done' } : current));
  }, [cancelFrame]);

  const reset = useCallback(() => {
    runId.current += 1;
    cancelFrame();
    abort.current?.abort();
    abort.current = null;
    buffer.current = { reasoning: '', text: '' };
    setState(EMPTY);
  }, [cancelFrame]);

  const clearLive = useCallback(() => {
    cancelFrame();
    buffer.current = { reasoning: '', text: '' };
    setState(EMPTY);
  }, [cancelFrame]);

  const start = useCallback(
    async ({ system, turns, settings, keys, onFinish }: StartOptions) => {
      const id = (runId.current += 1);
      cancelFrame();
      abort.current?.abort();
      const controller = new AbortController();
      abort.current = controller;
      buffer.current = { reasoning: '', text: '' };
      lastFlushAt.current = 0;

      const provider = settings.provider;
      const model = modelFor(settings.models, provider);

      setState({
        ...EMPTY,
        status: 'running',
      });

      const { MAX_TOKENS, runStream } = await import('~/llm/stream');
      if (!live.current || runId.current !== id) return;

      const stream = runStream({
        provider,
        model,
        apiKey: keyFor(keys, provider),
        ...(provider === 'custom' ? { baseUrl: settings.customBaseUrl } : {}),
        system,
        turns,
        maxTokens: MAX_TOKENS,
        signal: controller.signal,
      });

      let failed = false;
      for await (const event of stream) {
        if (!live.current || runId.current !== id) return;
        switch (event.type) {
          case 'reasoning':
            buffer.current.reasoning += event.text;
            schedule();
            break;
          case 'text':
            buffer.current.text += event.text;
            schedule();
            break;
          case 'error':
            failed = true;
            setState((current) => ({ ...current, status: 'error', error: event.message }));
            break;
          case 'usage':
          case 'done':
            break;
        }
      }

      if (!live.current || runId.current !== id) return;
      cancelFrame();
      const { reasoning, text } = buffer.current;
      setState((current) =>
        failed || current.status === 'error'
          ? { ...current, reasoning, text }
          : { ...current, reasoning, text, status: 'done' },
      );
      if (abort.current === controller) abort.current = null;
      if (!failed && text.trim()) {
        onFinish?.({ text, reasoning });
      }
    },
    [cancelFrame, schedule],
  );

  return { ...state, start, stop, reset, clearLive };
}
