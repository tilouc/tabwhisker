// one streaming request, as react state.
//
// deltas arrive far faster than a person can read, so they are gathered in a
// ref and flushed once per animation frame. without that, a long answer turns
// into thousands of renders and the window stutters.

import { useCallback, useEffect, useRef, useState } from 'react';
import { keyFor, modelFor } from '~/llm/models';
import { stripStreamingTags } from '~/shared/guidance';
import { findPrice, type Price } from '~/shared/pricing';
import type { Keys, Settings } from '~/shared/settings';
import type { Effort, Turn, Usage } from '~/shared/types';

export type RunStatus = 'idle' | 'running' | 'done' | 'error';

export interface RunState {
  status: RunStatus;
  reasoning: string;
  text: string;
  usage: Usage | null;
  price: Price | null;
  model: string | null;
  error: string | null;
}

export interface RunResult {
  /** clean answer text with any trailing <AUTOFILL> block stripped. */
  text: string;
  /** full unmodified model output so callers can extract structured <AUTOFILL> plans. */
  rawText: string;
  reasoning: string;
  usage: Usage | null;
  price: Price | null;
  model: string;
}

const EMPTY: RunState = {
  status: 'idle',
  reasoning: '',
  text: '',
  usage: null,
  price: null,
  model: null,
  error: null,
};

export interface StartOptions {
  system: string;
  turns: Turn[];
  settings: Settings;
  keys: Keys;
  /** optional per-run model override (e.g. dual-model fast autofill / refine routing). */
  modelOverride?: string;
  /** optional per-run reasoning effort override (e.g. `low` for fast autofill). */
  effortOverride?: Effort;
  /** called at most once per animation frame with raw streamed text (for live <AUTOFILL> previews). */
  onRawText?(rawText: string): void;
  /** called once with the finished result, if any text arrived without error. */
  onFinish?(result: RunResult): void;
}

export interface Run extends RunState {
  start(options: StartOptions): Promise<void>;
  stop(): void;
  reset(): void;
  /** clears the live stream text/reasoning while keeping the last usage/price readout. */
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
  const rawListener = useRef<((rawText: string) => void) | undefined>(undefined);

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
    setState((current) => ({ ...current, reasoning, text: stripStreamingTags(text) }));
    rawListener.current?.(text);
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
    setState((current) => ({
      ...current,
      status: 'idle',
      reasoning: '',
      text: '',
      error: null,
    }));
  }, [cancelFrame]);

  const start = useCallback(
    async ({
      system,
      turns,
      settings,
      keys,
      modelOverride,
      effortOverride,
      onRawText,
      onFinish,
    }: StartOptions) => {
      const id = (runId.current += 1);
      cancelFrame();
      abort.current?.abort();
      const controller = new AbortController();
      abort.current = controller;
      buffer.current = { reasoning: '', text: '' };
      lastFlushAt.current = 0;
      rawListener.current = onRawText;

      const provider = settings.provider;
      const model = modelOverride?.trim() || modelFor(settings.models, provider);
      const price = findPrice(provider, model);
      let usage: Usage | null = null;

      setState({
        ...EMPTY,
        status: 'running',
        price,
        model,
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
        effort: effortOverride ?? settings.effort,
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
          case 'usage':
            usage = event.usage;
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

      if (!live.current || runId.current !== id) return;
      cancelFrame();
      const { reasoning, text: rawText } = buffer.current;
      const cleanText = stripStreamingTags(rawText);
      setState((current) =>
        failed || current.status === 'error'
          ? { ...current, reasoning, text: cleanText }
          : { ...current, reasoning, text: cleanText, status: 'done' },
      );
      if (abort.current === controller) abort.current = null;
      if (!failed && rawText.trim()) {
        onFinish?.({ text: cleanText, rawText, reasoning, usage, price, model });
      }
    },
    [cancelFrame, schedule],
  );

  return { ...state, start, stop, reset, clearLive };
}
