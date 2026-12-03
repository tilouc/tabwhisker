// the chat tab: open conversation, optionally with a screenshot of the tab or
// a passage quoted from the page.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Empty, Note, Spinner, UsageLine } from '~/app/components/bits';
import Markdown from '~/app/components/markdown';
import { ShotStrip } from '~/app/components/shots';
import { useRun } from '~/app/state/run';
import { useSettings } from '~/app/state/settings';
import { useShots } from '~/app/state/shots';
import { modelFor } from '~/llm/models';
import { chatPrompt } from '~/llm/prompts';
import { textPart, type Part, type Turn } from '~/shared/types';

export interface ChatSeed {
  /** the solve answer, carried over so a follow-up needs no re-explaining. */
  grounding?: Turn[];
  /** text dropped into the composer, from the context menu. */
  draft?: string;
  /** bumped every time a new seed arrives, so repeats still register. */
  nonce: number;
}

interface Entry {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  shots: string[];
}

let nextId = 0;

export function ChatTab({ seed }: { seed: ChatSeed }): JSX.Element {
  const { settings, keys } = useSettings();
  const shots = useShots();
  const run = useRun();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [grounding, setGrounding] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const model = modelFor(settings.models, settings.provider);
  const running = run.status === 'running';

  useEffect(() => {
    if (seed.nonce === 0) return;
    if (seed.grounding?.length) setGrounding(seed.grounding);
    if (seed.draft) setDraft((current) => (current ? `${current}\n${seed.draft}` : seed.draft!));
    inputRef.current?.focus();
  }, [seed]);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 140;
    if (atBottom || !running) body.scrollTop = body.scrollHeight;
  }, [entries, run.text, running]);

  const send = useCallback(() => {
    const text = draft.trim();
    const images = shots.parts();
    if (!text && !images.length) return;

    const parts: Part[] = [...images];
    parts.push(textPart(text || 'What is in this screenshot?'));

    const history: Turn[] = [
      ...grounding,
      ...entries.map((entry) => ({
        role: entry.role,
        parts: [textPart(entry.text)],
      })),
      { role: 'user' as const, parts },
    ];

    setEntries((current) => [
      ...current,
      {
        id: (nextId += 1),
        role: 'user',
        text: text || 'what is in this screenshot?',
        shots: shots.shots.map((shot) => shot.dataUrl),
      },
    ]);
    setDraft('');
    shots.clear();

    void run.start({
      system: chatPrompt({
        replyLanguage: settings.replyLanguage,
        codeLanguage: settings.codeLanguage,
      }),
      turns: history,
      settings,
      keys,
      onFinish(answer) {
        setEntries((current) => [
          ...current,
          { id: (nextId += 1), role: 'assistant', text: answer, shots: [] },
        ]);
        run.reset();
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft, shots, grounding, entries, settings, keys]);

  const clear = useCallback(() => {
    run.reset();
    shots.clear();
    setEntries([]);
    setGrounding([]);
    setDraft('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="tw-tab">
      {grounding.length ? (
        <Note>
          carrying your last answer as context.{' '}
          <button type="button" className="tw-inline-btn" onClick={() => setGrounding([])}>
            drop it
          </button>
        </Note>
      ) : null}

      <div className="tw-body" ref={bodyRef}>
        {!entries.length && !running ? (
          <Empty>ask anything. attach a screenshot of the tab if it helps.</Empty>
        ) : null}

        {entries.map((entry) => (
          <div key={entry.id} className={entry.role === 'user' ? 'tw-said tw-said-user' : 'tw-said'}>
            {entry.shots.length ? (
              <div className="tw-said-shots">
                {entry.shots.map((url, index) => (
                  <img key={index} src={url} alt={`attached screenshot ${index + 1}`} />
                ))}
              </div>
            ) : null}
            {entry.role === 'user' ? <p>{entry.text}</p> : <Markdown>{entry.text}</Markdown>}
          </div>
        ))}

        {running ? (
          <div className="tw-said">
            {run.reasoning && !run.text ? (
              <details className="tw-thinking" open>
                <summary>thinking</summary>
                <p>{run.reasoning}</p>
              </details>
            ) : null}
            {run.text ? (
              <Markdown>{run.text}</Markdown>
            ) : (
              <div className="tw-waiting">
                <Spinner /> thinking…
              </div>
            )}
          </div>
        ) : null}
      </div>

      {run.error ? <Note tone="bad">{run.error}</Note> : null}
      {shots.error ? <Note tone="bad">{shots.error}</Note> : null}

      <ShotStrip shots={shots.shots} onRemove={shots.remove} />

      <div className="tw-composer">
        <textarea
          ref={inputRef}
          className="tw-input tw-textarea"
          rows={2}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              if (!running) send();
            }
          }}
          placeholder="ask anything — enter to send, shift+enter for a new line"
          disabled={running}
        />
        <div className="tw-controls">
          <Button tone="plain" onClick={() => void shots.capture()} disabled={shots.busy || running}>
            {shots.busy ? <Spinner /> : null} attach screenshot
          </Button>
          {running ? (
            <Button tone="quiet" onClick={run.stop}>
              stop
            </Button>
          ) : (
            <Button tone="accent" onClick={send} disabled={!draft.trim() && !shots.shots.length}>
              send
            </Button>
          )}
          <Button
            tone="quiet"
            onClick={clear}
            disabled={!entries.length && !grounding.length && !draft}
          >
            clear
          </Button>
        </div>
      </div>

      <UsageLine usage={run.usage} price={run.price} model={model} />
    </div>
  );
}
