// the chat tab: open conversation, optionally with a screenshot of the tab or
// a passage quoted from the page.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AnswerSkeleton,
  Button,
  Empty,
  INPUT_CLASSES,
  Note,
  Spinner,
  ThinkingDisclosure,
  UsageLine,
} from '~/app/components/bits';
import Markdown from '~/app/components/markdown';
import { ImageLightbox, ShotStrip } from '~/app/components/shots';
import { useRun } from '~/app/state/run';
import { useSettings } from '~/app/state/settings';
import { useShots } from '~/app/state/shots';
import { modelFor } from '~/llm/models';
import { chatPrompt } from '~/llm/prompts';
import type { Price } from '~/shared/pricing';
import { imagePart, textPart, type Part, type Turn, type Usage } from '~/shared/types';

export interface ChatSeed {
  /** the solve answer, carried over so a follow-up needs no re-explaining. */
  grounding?: Turn[];
  /** text dropped into the composer, from the context menu. */
  draft?: string;
  /** bumped every time a new seed arrives, so repeats still register. */
  nonce: number;
}

interface AttachedShot {
  dataUrl: string;
  base64: string;
}

interface Entry {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  reasoning?: string;
  shots: AttachedShot[];
}

interface LastUsage {
  usage: Usage;
  price: Price | null;
  model: string;
}

let nextId = 0;

export function ChatTab({ seed }: { seed: ChatSeed }): JSX.Element {
  const { settings, keys } = useSettings();
  const shots = useShots();
  const run = useRun();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [grounding, setGrounding] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [lastUsage, setLastUsage] = useState<LastUsage | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const model = modelFor(settings.models, settings.provider);
  const running = run.status === 'running';

  const { start: startRun, stop: stopRun, reset: resetRun, clearLive } = run;
  const { clear: clearShots, capture: captureShot, parts: shotParts } = shots;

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
    const attached = shots.shots.map((shot) => ({ dataUrl: shot.dataUrl, base64: shot.base64 }));
    const images = shotParts();
    if (!text && !images.length) return;

    const parts: Part[] = [...images, textPart(text || 'What is in this screenshot?')];

    const history: Turn[] = [
      ...grounding,
      ...entries.map((entry) => ({
        role: entry.role,
        parts: [
          ...entry.shots.map((shot) => imagePart(shot.base64, 'image/jpeg')),
          textPart(entry.text),
        ],
      })),
      { role: 'user' as const, parts },
    ];

    setEntries((current) => [
      ...current,
      {
        id: (nextId += 1),
        role: 'user',
        text: text || 'what is in this screenshot?',
        shots: attached,
      },
    ]);
    setDraft('');
    clearShots();

    void startRun({
      system: chatPrompt({
        replyLanguage: settings.replyLanguage,
        codeLanguage: settings.codeLanguage,
      }),
      turns: history,
      settings,
      keys,
      onFinish(result) {
        setEntries((current) => [
          ...current,
          {
            id: (nextId += 1),
            role: 'assistant',
            text: result.text,
            ...(result.reasoning ? { reasoning: result.reasoning } : {}),
            shots: [],
          },
        ]);
        if (result.usage) {
          setLastUsage({ usage: result.usage, price: result.price, model: result.model });
        }
        clearLive();
      },
    });
  }, [draft, shots.shots, shotParts, grounding, entries, clearShots, startRun, settings, keys, clearLive]);

  const clear = useCallback(() => {
    resetRun();
    clearShots();
    setEntries([]);
    setGrounding([]);
    setLastUsage(null);
    setDraft('');
  }, [resetRun, clearShots]);

  const displayUsage = run.usage ?? lastUsage?.usage ?? null;
  const displayPrice = run.usage ? run.price : (lastUsage?.price ?? null);
  const displayModel = run.usage ? model : (lastUsage?.model ?? model);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5 p-2.5">
      {grounding.length ? (
        <Note>
          carrying your last answer as context.{' '}
          <button
            type="button"
            className="cursor-pointer border-0 bg-transparent p-0 font-medium text-accent underline underline-offset-2 hover:text-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            onClick={() => setGrounding([])}
          >
            drop it
          </button>
        </Note>
      ) : null}

      <div
        ref={bodyRef}
        className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain pr-0.5"
        aria-busy={running}
      >
        {!entries.length && !running ? (
          <Empty showMark>
            ask anything. attach a screenshot of the tab or right-click selected text on any page.
          </Empty>
        ) : null}

        {entries.map((entry) =>
          entry.role === 'user' ? (
            <div
              key={entry.id}
              className="rounded-lg border border-border/70 bg-elevated/70 px-2.5 py-2 text-foreground"
            >
              {entry.shots.length ? (
                <div className="mb-1.5 flex flex-wrap gap-1.5">
                  {entry.shots.map((shot, index) => (
                    <button
                      key={index}
                      type="button"
                      onClick={() => setPreviewUrl(shot.dataUrl)}
                      className="h-9 w-14 cursor-zoom-in overflow-hidden rounded-md border border-border bg-canvas p-0 transition-all duration-150 hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      aria-label={`preview attached screenshot ${index + 1}`}
                    >
                      <img
                        src={shot.dataUrl}
                        alt={`attached screenshot ${index + 1}`}
                        className="h-full w-full object-cover object-top-left"
                      />
                    </button>
                  ))}
                </div>
              ) : null}
              <p className="m-0 whitespace-pre-wrap text-[12.5px] leading-relaxed text-foreground">
                {entry.text}
              </p>
            </div>
          ) : (
            <div key={entry.id} className="border-b border-border/50 pb-2.5 last:border-b-0 last:pb-0">
              {entry.reasoning ? <ThinkingDisclosure reasoning={entry.reasoning} /> : null}
              <Markdown>{entry.text}</Markdown>
            </div>
          ),
        )}

        {running ? (
          <div className="pb-1">
            {run.reasoning ? (
              <ThinkingDisclosure reasoning={run.reasoning} streaming={!run.text} />
            ) : null}
            {run.text ? <Markdown>{run.text}</Markdown> : <AnswerSkeleton label="thinking…" />}
          </div>
        ) : null}
      </div>

      {run.error ? <Note tone="bad">{run.error}</Note> : null}
      {shots.error ? <Note tone="bad">{shots.error}</Note> : null}

      <ShotStrip shots={shots.shots} onRemove={shots.remove} label="attached screenshots" />

      <div className="flex shrink-0 flex-col gap-1.5">
        <textarea
          ref={inputRef}
          data-chat-input
          className={`${INPUT_CLASSES} resize-none leading-snug`}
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
          aria-label="message tabwhisker"
          disabled={running}
        />
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            tone="plain"
            onClick={() => void captureShot()}
            disabled={shots.busy || running}
          >
            {shots.busy ? <Spinner /> : null} attach screenshot
          </Button>
          {running ? (
            <Button tone="quiet" onClick={stopRun}>
              stop
            </Button>
          ) : (
            <Button tone="accent" onClick={send} disabled={!draft.trim() && !shots.shots.length}>
              send
            </Button>
          )}
          <Button
            tone="quiet"
            className="ml-auto"
            onClick={clear}
            disabled={!entries.length && !grounding.length && !draft && !shots.shots.length}
          >
            clear
          </Button>
        </div>
      </div>

      <UsageLine usage={displayUsage} price={displayPrice} model={displayModel} />

      {previewUrl ? (
        <ImageLightbox
          src={previewUrl}
          alt="attached screenshot, full size"
          onClose={() => setPreviewUrl(null)}
        />
      ) : null}
    </div>
  );
}
