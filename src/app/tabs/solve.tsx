// the solve tab: capture the question, get an answer, debug it if it was
// wrong, or carry it into chat to dig further.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Empty, Note, Spinner, UsageLine } from '~/app/components/bits';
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

  const options = { replyLanguage: settings.replyLanguage, codeLanguage: settings.codeLanguage };
  const model = modelFor(settings.models, settings.provider);
  const hasAnswer = answer.trim().length > 0;

  // the live answer follows the stream unless the user has scrolled up.
  useEffect(() => {
    const body = bodyRef.current;
    if (!body || run.status !== 'running') return;
    const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 120;
    if (atBottom) body.scrollTop = body.scrollHeight;
  }, [run.text, run.status]);

  const solve = useCallback(() => {
    if (!shots.shots.length) return;
    setMode('solve');
    setAnswer('');
    const turns: Turn[] = [
      { role: 'user', parts: [...shots.parts(), textPart(solveWithNote(note))] },
    ];
    void run.start({
      system: solvePrompt(options),
      turns,
      settings,
      keys,
      onFinish: setAnswer,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shots, note, settings, keys]);

  /**
   * debug re-reads the screen after the answer failed, so the new screenshots
   * are the error and the old answer is the thing being corrected.
   */
  const debug = useCallback(() => {
    if (!shots.shots.length || !hasAnswer) return;
    setMode('debug');
    const previous = answer;
    const turns: Turn[] = [
      { role: 'user', parts: [textPart('Here is the question I showed you.')] },
      { role: 'assistant', parts: [textPart(previous)] },
      { role: 'user', parts: [...shots.parts(), textPart(DEBUG_INSTRUCTION)] },
    ];
    void run.start({
      system: debugPrompt(options),
      turns,
      settings,
      keys,
      onFinish: setAnswer,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shots, answer, hasAnswer, settings, keys]);

  const startOver = useCallback(() => {
    run.reset();
    shots.clear();
    setAnswer('');
    setNote('');
    setMode('solve');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // the keyboard shortcuts arrive here through the shell.
  useEffect(() => {
    register({
      run(command) {
        if (command === 'capture') void shots.capture();
        else if (command === 'reset') startOver();
        else if (command === 'solve') {
          if (hasAnswer && run.status !== 'running') debug();
          else solve();
        }
      },
    });
    return () => register(null);
  }, [register, shots, startOver, solve, debug, hasAnswer, run.status]);

  const running = run.status === 'running';
  const live = run.text || run.reasoning;

  return (
    <div className="tw-tab">
      <div className="tw-controls">
        <Button tone="plain" onClick={() => void shots.capture()} disabled={shots.busy || running}>
          {shots.busy ? <Spinner /> : null} screenshot
        </Button>
        {hasAnswer ? (
          <Button tone="accent" onClick={debug} disabled={running || !shots.shots.length}>
            debug
          </Button>
        ) : (
          <Button tone="accent" onClick={solve} disabled={running || !shots.shots.length}>
            solve
          </Button>
        )}
        {running ? (
          <Button tone="quiet" onClick={run.stop}>
            stop
          </Button>
        ) : (
          <Button tone="quiet" onClick={startOver} disabled={!shots.shots.length && !hasAnswer}>
            start over
          </Button>
        )}
      </div>

      <ShotStrip shots={shots.shots} onRemove={shots.remove} />

      <input
        className="tw-input"
        value={note}
        onChange={(event) => setNote(event.target.value)}
        placeholder="optional: a hint, or which part to answer"
        disabled={running}
      />

      {shots.error ? <Note tone="bad">{shots.error}</Note> : null}
      {run.error ? <Note tone="bad">{run.error}</Note> : null}

      <div className="tw-body" ref={bodyRef}>
        {!live && !running ? (
          <Empty>
            {shots.shots.length
              ? `${shots.shots.length} screenshot${shots.shots.length > 1 ? 's' : ''} ready — hit solve.`
              : `screenshot the question, up to ${MAX_SHOTS} times, then hit solve.`}
          </Empty>
        ) : null}

        {run.reasoning ? (
          <details className="tw-thinking">
            <summary>thinking</summary>
            <p>{run.reasoning}</p>
          </details>
        ) : null}

        {run.text ? <Markdown>{run.text}</Markdown> : null}

        {running && !run.text ? (
          <div className="tw-waiting">
            <Spinner /> {mode === 'debug' ? 'looking at what went wrong…' : 'reading the screen…'}
          </div>
        ) : null}
      </div>

      <UsageLine usage={run.usage} price={run.price} model={model} />

      {hasAnswer && !running ? (
        <div className="tw-footer-actions">
          <Button tone="quiet" onClick={() => onFollowUp(answer)}>
            ask a follow-up
          </Button>
        </div>
      ) : null}
    </div>
  );
}
