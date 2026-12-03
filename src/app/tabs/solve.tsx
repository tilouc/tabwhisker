// the solve tab: capture the question, get an answer, debug it with a fresh
// screenshot if it failed, or carry it into chat to dig further.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AnswerSkeleton,
  Button,
  Empty,
  INPUT_CLASSES,
  Kbd,
  Note,
  Spinner,
  ThinkingDisclosure,
  UsageLine,
} from '~/app/components/bits';
import Markdown from '~/app/components/markdown';
import { ShotStrip } from '~/app/components/shots';
import { useRun } from '~/app/state/run';
import { useSettings } from '~/app/state/settings';
import { MAX_SHOTS, useShots } from '~/app/state/shots';
import { modelFor } from '~/llm/models';
import {
  DEBUG_INSTRUCTION,
  debugPrompt,
  solvePrompt,
  solveWithNote,
} from '~/llm/prompts';
import type { UiCommand } from '~/shared/protocol';
import { textPart, type Turn } from '~/shared/types';

export interface SolveHandle {
  run(command: UiCommand): void;
}

export function SolveTab({
  onFollowUp,
  register,
}: {
  onFollowUp(answer: string): void;
  register(handle: SolveHandle | null): void;
}): JSX.Element {
  const { settings, keys } = useSettings();
  const shots = useShots();
  const run = useRun();
  const [note, setNote] = useState('');
  const [answer, setAnswer] = useState('');
  const [mode, setMode] = useState<'solve' | 'debug'>('solve');
  const bodyRef = useRef<HTMLDivElement>(null);

  const model = modelFor(settings.models, settings.provider);
  const hasAnswer = answer.trim().length > 0;
  const running = run.status === 'running';
  const live = Boolean(run.text || run.reasoning);

  // follow the live stream unless the user scrolled up to read.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || !running) return;
    const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 120;
    if (atBottom) body.scrollTop = body.scrollHeight;
  }, [run.text, running]);

  const { start: startRun, reset: resetRun, stop: stopRun } = run;
  const { clear: clearShots, capture: captureShot, parts: shotParts } = shots;

  const solve = useCallback(() => {
    if (!shots.shots.length) return;
    setMode('solve');
    setAnswer('');
    const turns: Turn[] = [
      { role: 'user', parts: [...shotParts(), textPart(solveWithNote(note))] },
    ];
    void startRun({
      system: solvePrompt({
        replyLanguage: settings.replyLanguage,
        codeLanguage: settings.codeLanguage,
      }),
      turns,
      settings,
      keys,
      onFinish(result) {
        setAnswer(result.text);
        // clear the consumed question shots so a subsequent debug capture never
        // accidentally re-sends the original question as if it were the error.
        clearShots();
      },
    });
  }, [shots.shots.length, shotParts, note, startRun, settings, keys, clearShots]);

  /**
   * debug re-reads the screen after the answer failed, so the newly captured
   * screenshots show the error and the old answer is what gets corrected.
   */
  const debug = useCallback(() => {
    if (!shots.shots.length || !hasAnswer) return;
    setMode('debug');
    const previous = answer;
    const turns: Turn[] = [
      { role: 'user', parts: [textPart('Here is the question I showed you.')] },
      { role: 'assistant', parts: [textPart(previous)] },
      { role: 'user', parts: [...shotParts(), textPart(DEBUG_INSTRUCTION)] },
    ];
    void startRun({
      system: debugPrompt({
        replyLanguage: settings.replyLanguage,
        codeLanguage: settings.codeLanguage,
      }),
      turns,
      settings,
      keys,
      onFinish(result) {
        setAnswer(result.text);
        clearShots();
      },
    });
  }, [shots.shots.length, hasAnswer, answer, shotParts, startRun, settings, keys, clearShots]);

  const startOver = useCallback(() => {
    resetRun();
    clearShots();
    setAnswer('');
    setNote('');
    setMode('solve');
  }, [resetRun, clearShots]);

  // keyboard shortcuts arrive here through the shell.
  useEffect(() => {
    register({
      run(command) {
        if (command === 'capture') void captureShot();
        else if (command === 'reset') startOver();
        else if (command === 'solve') {
          if (hasAnswer && !running) debug();
          else solve();
        }
      },
    });
    return () => register(null);
  }, [register, captureShot, startOver, solve, debug, hasAnswer, running]);

  const debugReady = hasAnswer && shots.shots.length > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5 p-2.5">
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <Button
          tone="plain"
          data-action="screenshot"
          onClick={() => void captureShot()}
          disabled={shots.busy || running}
          title={hasAnswer ? 'capture error or feedback to debug (alt+shift+s)' : 'capture tab (alt+shift+s)'}
        >
          {shots.busy ? <Spinner /> : null}
          <span>{hasAnswer ? 'screenshot error' : 'screenshot'}</span>
        </Button>

        {hasAnswer ? (
          <Button
            tone="accent"
            data-action="debug"
            onClick={debug}
            disabled={running || !debugReady}
            title={debugReady ? 'send error screenshot to fix answer (alt+shift+a)' : 'capture the error or feedback first'}
          >
            debug
          </Button>
        ) : (
          <Button
            tone="accent"
            data-action="solve"
            onClick={solve}
            disabled={running || !shots.shots.length}
            title={shots.shots.length ? 'solve captured screenshots (alt+shift+a)' : 'take a screenshot first'}
          >
            solve
          </Button>
        )}

        {running ? (
          <Button tone="quiet" onClick={stopRun}>
            stop
          </Button>
        ) : (
          <Button
            tone="quiet"
            onClick={startOver}
            disabled={!shots.shots.length && !hasAnswer && !note}
            title="clear screenshots and answer (alt+shift+x)"
          >
            start over
          </Button>
        )}
      </div>

      <ShotStrip
        shots={shots.shots}
        onRemove={shots.remove}
        label={hasAnswer ? 'error screenshots for debugging' : 'question screenshots'}
      />

      {!hasAnswer ? (
        <input
          className={INPUT_CLASSES}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !running && shots.shots.length > 0) {
              event.preventDefault();
              solve();
            }
          }}
          placeholder="optional: a hint, or which part to answer"
          aria-label="optional hint or instructions"
          disabled={running}
        />
      ) : null}

      {shots.error ? <Note tone="bad">{shots.error}</Note> : null}
      {run.error ? <Note tone="bad">{run.error}</Note> : null}

      <div
        ref={bodyRef}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-0.5"
        aria-busy={running}
      >
        {!live && !running ? (
          <Empty
            showMark
            hint={
              shots.shots.length ? (
                <>
                  <Kbd>alt+shift+a</Kbd>
                  <span>to solve</span>
                </>
              ) : (
                <>
                  <Kbd>alt+shift+s</Kbd>
                  <span>capture</span>
                  <span aria-hidden="true">·</span>
                  <Kbd>alt+shift+a</Kbd>
                  <span>solve</span>
                </>
              )
            }
          >
            {shots.shots.length
              ? `${shots.shots.length} screenshot${shots.shots.length > 1 ? 's' : ''} ready — hit solve.`
              : `screenshot the question, up to ${MAX_SHOTS} times, then hit solve.`}
          </Empty>
        ) : null}

        {run.reasoning ? (
          <ThinkingDisclosure reasoning={run.reasoning} streaming={running && !run.text} />
        ) : null}

        {run.text ? <Markdown>{run.text}</Markdown> : null}

        {running && !run.text ? (
          <AnswerSkeleton
            label={mode === 'debug' ? 'looking at what went wrong…' : 'reading the screen…'}
          />
        ) : null}
      </div>

      <UsageLine usage={run.usage} price={run.price} model={model} />

      {hasAnswer && !running ? (
        <div className="flex shrink-0 items-center justify-between gap-2 pt-0.5">
          <span className="text-[11px] text-subtle">
            {shots.shots.length ? 'ready to debug.' : 'wrong answer? screenshot the error to debug.'}
          </span>
          <Button tone="quiet" size="sm" onClick={() => onFollowUp(answer)}>
            ask a follow-up →
          </Button>
        </div>
      ) : null}
    </div>
  );
}
