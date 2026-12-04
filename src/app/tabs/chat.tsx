// the chat tab: open conversation about any page, optionally with full or
// circled screenshots, spatial highlights ([POINT]/[RECT]), tap-friendly
// <NEXT_ACTIONS> chips, push-to-talk voice, in-place field refinement, or autofill.

import { useCallback, useEffect, useRef, useState } from 'react';
import { AutofillBar } from '~/app/components/autofill-bar';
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
import { useAutofill } from '~/app/state/autofill';
import { useRun } from '~/app/state/run';
import { useSettings } from '~/app/state/settings';
import { useShots, type Shot } from '~/app/state/shots';
import { useVoiceInput } from '~/app/state/voice';
import { modelFor } from '~/llm/models';
import {
  AUTOFILL_WITHOUT_NOTE,
  autofillPrompt,
  chatPrompt,
  refineFieldPrompt,
  withFieldSnapshot,
} from '~/llm/prompts';
import {
  extractAutofillPlan,
  extractPartialAutofillPlan,
  type DomSnapshot,
} from '~/shared/autofill';
import { extractGuidance, extractGuidanceMarks } from '~/shared/guidance';
import type { Price } from '~/shared/pricing';
import type {
  AckReply,
  ActiveFieldReply,
  RuntimeMessage,
  SnapshotReply,
} from '~/shared/protocol';
import { imagePart, textPart, type Part, type Turn, type Usage } from '~/shared/types';

export interface ChatSeed {
  /** the solve answer, carried over so a follow-up needs no re-explaining. */
  grounding?: Turn[];
  /** text dropped into the composer, from the context menu or a <NEXT_ACTIONS> chip. */
  draft?: string;
  /** when true, immediately dispatches `draft` once seeded. */
  autoSend?: boolean;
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

async function fetchLiveSnapshot(): Promise<DomSnapshot | null> {
  try {
    const reply = (await chrome.runtime.sendMessage({
      type: 'snapshot-page',
    } satisfies RuntimeMessage)) as SnapshotReply | undefined;
    return reply?.ok ? reply.snapshot : null;
  } catch {
    return null;
  }
}

export function ChatTab({
  active = false,
  seed,
}: {
  active?: boolean;
  seed: ChatSeed;
}): JSX.Element {
  const { settings, keys, update } = useSettings();
  const shots = useShots();
  const run = useRun();
  const autofill = useAutofill(settings, update);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [grounding, setGrounding] = useState<Turn[]>([]);
  const [draft, setDraft] = useState('');
  const [nextActions, setNextActions] = useState<string[]>([]);
  const [circling, setCircling] = useState(false);
  const [refineStatus, setRefineStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [lastUsage, setLastUsage] = useState<LastUsage | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const lastMarksSig = useRef('');

  const model = modelFor(settings.models, settings.provider);
  const running = run.status === 'running';

  const { start: startRun, stop: stopRun, reset: resetRun, clearLive } = run;
  const {
    clear: clearShots,
    capture: captureShot,
    addCroppedShot,
    parts: shotParts,
    latestSnapshot,
  } = shots;
  const { presentPlan, previewPlan, reset: resetAutofill } = autofill;

  const voice = useVoiceInput({
    onTranscript: (text) => setDraft(text),
    onFinal: (text) => setDraft(text),
  });

  useEffect(() => {
    const onRuntime = (message: RuntimeMessage): undefined => {
      if (message.type === 'circle-cancelled') {
        setCircling(false);
        return undefined;
      }
      if (message.type === 'circle-captured' && active) {
        setCircling(false);
        void addCroppedShot(message.dataUrl, message.rect, {
          snapshot: message.snapshot ?? null,
          ...(message.snappedText ? { snappedText: message.snappedText } : {}),
        });
      }
      return undefined;
    };
    chrome.runtime.onMessage.addListener(onRuntime);
    return () => chrome.runtime.onMessage.removeListener(onRuntime);
  }, [active, addCroppedShot]);

  const toggleCircleSelect = useCallback(async () => {
    if (circling) {
      setCircling(false);
      await chrome.runtime.sendMessage({ type: 'cancel-circle-select' } satisfies RuntimeMessage).catch(() => {});
      return;
    }
    setCircling(true);
    await chrome.runtime
      .sendMessage({ type: 'start-circle-select', accent: settings.accent } satisfies RuntimeMessage)
      .catch(() => setCircling(false));
  }, [circling, settings.accent]);

  const pushMarksIfChanged = useCallback(
    (rawText: string, allowSpatial: boolean) => {
      if (!allowSpatial) return;
      const marks = extractGuidanceMarks(rawText);
      const sig = JSON.stringify(marks);
      if (sig === lastMarksSig.current) return;
      lastMarksSig.current = sig;
      if (marks.length > 0) {
        chrome.runtime
          .sendMessage({ type: 'set-guidance', marks, accent: settings.accent } satisfies RuntimeMessage)
          .catch(() => {});
      }
    },
    [settings.accent],
  );

  const sendMessage = useCallback(
    async (options?: { forceAutofill?: boolean; overrideText?: string; overrideGrounding?: Turn[] }) => {
      if (running || shots.busy) return;
      const forceAutofill = options?.forceAutofill === true;
      const text = (options?.overrideText ?? draft).trim();
      const wantSnapshot = forceAutofill || settings.autofillMode !== 'off';

      let activeShots: Shot[] = shots.shots;
      let activeSnapshot: DomSnapshot | null = wantSnapshot ? latestSnapshot() : null;
      let domOnlyFast = false;

      if (forceAutofill) {
        if (!activeShots.length) {
          if (settings.autofillFastMode) {
            const liveSnap = await fetchLiveSnapshot();
            if (liveSnap && liveSnap.fields.length > 0 && (liveSnap.pageText?.length ?? 0) >= 40) {
              activeSnapshot = liveSnap;
              domOnlyFast = true;
            }
          }
          if (!domOnlyFast) {
            const captured = await captureShot({ includeSnapshot: true });
            if (!captured) return;
            activeShots = [captured];
            activeSnapshot = captured.snapshot ?? null;
          }
        } else if (!activeSnapshot) {
          activeSnapshot = await fetchLiveSnapshot();
        }
      }

      const attached = activeShots.map((shot) => ({ dataUrl: shot.dataUrl, base64: shot.base64 }));
      const images = shotParts(activeShots);
      if (!text && !images.length && !domOnlyFast) return;

      const includeAutofill = Boolean(activeSnapshot?.fields.length) && wantSnapshot;
      const includeSpatial = !forceAutofill && activeShots.some((s) => !s.cropped);
      const snappedContext = activeShots
        .map((s) => s.snappedText)
        .filter((t): t is string => Boolean(t?.trim()))
        .join('\n');

      const visibleUserText =
        text || (forceAutofill ? 'fill visible fields on this page' : 'what is in this screenshot?');
      const promptBase =
        text || (forceAutofill ? AUTOFILL_WITHOUT_NOTE : 'What is in this screenshot?');
      const promptWithSnap = snappedContext
        ? `${promptBase}\n\nSelected element text:\n${snappedContext}`
        : promptBase;
      const promptText = withFieldSnapshot(
        promptWithSnap,
        includeAutofill ? activeSnapshot : null,
        {
          includePageText: domOnlyFast,
          profile: includeAutofill ? settings.autofillProfile : '',
        },
      );

      const parts: Part[] = [...images, textPart(promptText)];
      const activeGrounding = options?.overrideGrounding ?? grounding;

      const history: Turn[] = [
        ...activeGrounding,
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
          text: visibleUserText,
          shots: attached,
        },
      ]);
      setDraft('');
      setNextActions([]);
      setRefineStatus(null);
      clearShots();
      lastMarksSig.current = '';

      const system =
        forceAutofill && includeAutofill && settings.autofillFastMode && !entries.length
          ? autofillPrompt({
              replyLanguage: settings.replyLanguage,
              codeLanguage: settings.codeLanguage,
              includeAutofill: true,
            })
          : chatPrompt({
              replyLanguage: settings.replyLanguage,
              codeLanguage: settings.codeLanguage,
              includeAutofill,
              includeSpatial,
              includeNextActions: !forceAutofill,
            });

      await startRun({
        system,
        turns: history,
        settings,
        keys,
        ...(forceAutofill && settings.autofillFastMode ? { effortOverride: 'low' as const } : {}),
        onRawText(rawText) {
          pushMarksIfChanged(rawText, includeSpatial);
          if (!includeAutofill) return;
          const partial = extractPartialAutofillPlan(rawText, activeSnapshot);
          if (partial) previewPlan(partial, { force: forceAutofill });
        },
        onFinish(result) {
          const guidance = extractGuidance(result.rawText);
          const extracted = extractAutofillPlan(result.rawText, activeSnapshot);
          setEntries((current) => [
            ...current,
            {
              id: (nextId += 1),
              role: 'assistant',
              text: guidance.displayText || extracted.displayText || result.text,
              ...(result.reasoning ? { reasoning: result.reasoning } : {}),
              shots: [],
            },
          ]);
          setNextActions(guidance.nextActions);
          if (includeSpatial && guidance.marks.length > 0) {
            chrome.runtime
              .sendMessage({
                type: 'set-guidance',
                marks: guidance.marks,
                accent: settings.accent,
              } satisfies RuntimeMessage)
              .catch(() => {});
          }
          if (result.usage) {
            setLastUsage({ usage: result.usage, price: result.price, model: result.model });
          }
          void presentPlan(extracted.plan, {
            force: forceAutofill,
            focusFirst: forceAutofill && settings.autofillTabToAccept,
          });
          clearLive();
        },
      });
    },
    [
      running,
      shots.busy,
      shots.shots,
      draft,
      settings,
      keys,
      latestSnapshot,
      captureShot,
      shotParts,
      grounding,
      entries,
      clearShots,
      startRun,
      pushMarksIfChanged,
      previewPlan,
      presentPlan,
      clearLive,
    ],
  );

  useEffect(() => {
    if (seed.nonce === 0) return;
    if (seed.grounding?.length) setGrounding(seed.grounding);
    if (seed.draft && seed.autoSend) {
      void sendMessage({
        overrideText: seed.draft,
        ...(seed.grounding?.length ? { overrideGrounding: seed.grounding } : {}),
      });
      return;
    }
    if (seed.draft) setDraft((current) => (current ? `${current}\n${seed.draft}` : seed.draft!));
    inputRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seed]);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 140;
    if (atBottom || !running) body.scrollTop = body.scrollHeight;
  }, [entries, run.text, running]);

  const refineActiveField = useCallback(async () => {
    if (running || shots.busy) return;
    setRefineStatus(null);
    const instruction = draft.trim() || 'Improve clarity, grammar, and conciseness.';
    const activeField = (await chrome.runtime
      .sendMessage({ type: 'read-active-field' } satisfies RuntimeMessage)
      .catch(() => null)) as ActiveFieldReply | null;

    if (!activeField?.ok) {
      setRefineStatus({
        ok: false,
        text: activeField?.error || 'click inside a text field on the page first.',
      });
      return;
    }

    const fieldText = activeField.text ?? '';
    const prompt = fieldText.trim()
      ? `Current text in "${activeField.label || 'field'}":\n${fieldText}\n\nInstruction: ${instruction}`
      : `Write text for "${activeField.label || 'field'}":\n${instruction}`;

    await startRun({
      system: refineFieldPrompt({ replyLanguage: settings.replyLanguage }),
      turns: [{ role: 'user', parts: [textPart(prompt)] }],
      settings,
      keys,
      effortOverride: 'low',
      async onFinish(result) {
        const rewritten = result.text.trim();
        if (!rewritten) return;
        const applied = (await chrome.runtime
          .sendMessage({ type: 'replace-active-field', value: rewritten } satisfies RuntimeMessage)
          .catch(() => null)) as AckReply | null;
        if (applied?.ok) {
          setRefineStatus({ ok: true, text: `refined "${activeField.label || 'field'}" in place.` });
          setDraft('');
        } else {
          setRefineStatus({
            ok: false,
            text: applied?.error || 'could not update the page field directly.',
          });
        }
        clearLive();
      },
    });
  }, [running, shots.busy, draft, settings, keys, startRun, clearLive]);

  const clear = useCallback(() => {
    resetRun();
    clearShots();
    resetAutofill();
    setEntries([]);
    setGrounding([]);
    setNextActions([]);
    setRefineStatus(null);
    setLastUsage(null);
    setDraft('');
    lastMarksSig.current = '';
    chrome.runtime.sendMessage({ type: 'clear-guidance' } satisfies RuntimeMessage).catch(() => {});
  }, [resetRun, clearShots, resetAutofill]);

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
            ask anything about this page, circle an area, hold mic to speak, or hit fill page.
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

      {!running && nextActions.length > 0 ? (
        <div className="flex shrink-0 flex-wrap gap-1.5" data-next-actions>
          {nextActions.map((chip) => (
            <button
              key={chip}
              type="button"
              onClick={() => void sendMessage({ overrideText: chip })}
              className="cursor-pointer rounded-md border border-border bg-elevated px-2 py-1 text-[11px] text-muted transition-colors hover:border-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {chip}
            </button>
          ))}
        </div>
      ) : null}

      {voice.error ? (
        <Note tone="bad">
          {voice.error}{' '}
          {voice.needsMicPermission ? (
            <button
              type="button"
              onClick={voice.requestMicAccess}
              className="cursor-pointer border-0 bg-transparent p-0 font-medium text-accent underline underline-offset-2"
            >
              allow mic
            </button>
          ) : null}
        </Note>
      ) : null}
      {refineStatus ? <Note tone={refineStatus.ok ? 'good' : 'bad'}>{refineStatus.text}</Note> : null}
      {run.error ? <Note tone="bad">{run.error}</Note> : null}
      {shots.error ? <Note tone="bad">{shots.error}</Note> : null}

      <AutofillBar
        autofill={autofill}
        tabToAccept={settings.autofillTabToAccept}
        overlayOpacity={settings.autofillOverlayOpacity}
        acceptShortcut={settings.shortcuts.acceptSuggestion}
      />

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
              if (!running) void sendMessage();
            }
          }}
          placeholder={
            voice.listening
              ? 'listening… release mic when done'
              : 'ask anything — enter to send, shift+enter for a new line'
          }
          aria-label="message tabwhisker"
          disabled={running}
        />
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            tone="plain"
            onClick={() => void captureShot({ includeSnapshot: settings.autofillMode !== 'off' })}
            disabled={shots.busy || running}
          >
            {shots.busy ? <Spinner /> : null} screenshot
          </Button>
          <Button
            tone={circling ? 'accent' : 'plain'}
            data-action="chat-circle"
            onClick={() => void toggleCircleSelect()}
            disabled={shots.busy || running}
            title="circle or drag any area on the page to crop & attach"
          >
            {circling ? 'cancel' : 'circle'}
          </Button>
          {voice.supported ? (
            <Button
              tone={voice.listening ? 'accent' : 'plain'}
              data-action="chat-mic"
              disabled={running}
              onPointerDown={() => voice.start()}
              onPointerUp={() => voice.stop()}
              onPointerLeave={() => {
                if (voice.listening) voice.stop();
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  voice.toggle();
                }
              }}
              aria-pressed={voice.listening}
              title="hold to speak (push-to-talk)"
            >
              {voice.listening ? '● rec' : 'mic'}
            </Button>
          ) : null}
          <Button
            tone="plain"
            data-action="chat-autofill"
            onClick={() => void sendMessage({ forceAutofill: true })}
            disabled={shots.busy || running || autofill.busy}
            title="capture the active tab and suggest autofill actions"
          >
            fill page
          </Button>
          <Button
            tone="quiet"
            data-action="chat-refine"
            onClick={() => void refineActiveField()}
            disabled={shots.busy || running}
            title="rewrite the focused text field on the page using your prompt"
          >
            refine
          </Button>
          {running ? (
            <Button tone="quiet" onClick={stopRun}>
              stop
            </Button>
          ) : (
            <Button
              tone="accent"
              onClick={() => void sendMessage()}
              disabled={!draft.trim() && !shots.shots.length}
            >
              send
            </Button>
          )}
          <Button
            tone="quiet"
            className="ml-auto"
            onClick={clear}
            disabled={
              !entries.length &&
              !grounding.length &&
              !draft &&
              !shots.shots.length &&
              !autofill.plan &&
              !autofill.canUndo
            }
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
