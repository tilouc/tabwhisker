// one streaming request, as react state.
//
// deltas arrive far faster than a person can read, so they are gathered in a
// ref and flushed once per animation frame. without that, a long answer turns
// into thousands of renders and the window stutters.

import { useCallback, useEffect, useRef, useState } from 'react';
import { keyFor, modelFor } from '~/llm/models';
import { MAX_TOKENS, runStream } from '~/llm/stream';
import { findPrice, type Price } from '~/shared/pricing';
import type { Keys, Settings } from '~/shared/settings';
import type { Turn, Usage } from '~/shared/types';

export type RunStatus = 'idle' | 'running' | 'done' | 'error';

export interface RunState {
  status: RunStatus;
  reasoning: string;
  text: string;
  usage: Usage | null;
  price: Price | null;
  error: string | null;
}

const EMPTY: RunState = {
  status: 'idle',
  reasoning: '',
  text: '',
  usage: null,
  price: null,
  error: null,
};

export interface StartOptions {
  system: string;
  turns: Turn[];
  settings: Settings;
  keys: Keys;
  /** called once with the finished answer, if it finished at all. */
  onFinish?(text: string): void;
}

export interface Run extends RunState {
  start(options: StartOptions): Promise<void>;
  stop(): void;
  reset(): void;
}

export function useRun(): Run {
  const [state, setState] = useState<RunState>(EMPTY);
  const buffer = useRef({ reasoning: '', text: '' });
  const frame = useRef<number | null>(null);
  const abort = useRef<AbortController | null>(null);
  const live = useRef(true);

  useEffect(
    () => () => {
      live.current = false;
      abort.current?.abort();
      if (frame.current !== null) cancelAnimationFrame(frame.current);
    },
    [],
  );

  const flush = useCallback(() => {
    frame.current = null;
    if (!live.current) return;
    const { reasoning, text } = buffer.current;
    setState((current) => ({ ...current, reasoning, text }));
  }, []);

  const schedule = useCallback(() => {
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(flush);
  }, [flush]);

  const stop = useCallback(() => {
    abort.current?.abort();
    abort.current = null;
  }, []);

  const reset = useCallback(() => {
    stop();
    buffer.current = { reasoning: '', text: '' };
    setState(EMPTY);
  }, [stop]);

  const start = useCallback(
    async ({ system, turns, settings, keys, onFinish }: StartOptions) => {
      stop();
      const controller = new AbortController();
      abort.current = controller;
      buffer.current = { reasoning: '', text: '' };

      const provider = settings.provider;
      const model = modelFor(settings.models, provider);
      setState({
        ...EMPTY,
        status: 'running',
        price: findPrice(provider, model),
      });

      const stream = runStream({
        provider,
        model,
        apiKey: keyFor(keys, provider),
        system,
        turns,
        effort: settings.effort,
        maxTokens: MAX_TOKENS,
        signal: controller.signal,
      });

      let failed = false;
      for await (const event of stream) {
        if (!live.current) return;
        switch (event.type) {
          case 'reasoning':
            buffer.current.reasoning += event.text;
            schedule();
            break;
          case 'text':
            buffer.current.text += event.text;
            schedule();
            break;
          case 'usage':
            setState((current) => ({ ...current, usage: event.usage }));
            break;
          case 'error':
            failed = true;
            setState((current) => ({ ...current, status: 'error', error: event.message }));
            break;
          case 'done':
            break;
        }
      }

      if (!live.current) return;
      if (frame.current !== null) {
        cancelAnimationFrame(frame.current);
        frame.current = null;
      }
      const { reasoning, text } = buffer.current;
      setState((current) =>
        failed || current.status === 'error'
          ? { ...current, reasoning, text }
          : { ...current, reasoning, text, status: 'done' },
      );
      if (!failed && text.trim()) onFinish?.(text);
      abort.current = null;
    },
    [schedule, stop],
  );

  return { ...state, start, stop, reset };
}
