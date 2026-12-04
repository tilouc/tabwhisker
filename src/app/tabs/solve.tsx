// the solve tab: read the current page (with automatic, queued, or circled
// screenshots), answer directly, stream spatial highlights ([POINT]/[RECT]),
// offer tap-friendly <NEXT_ACTIONS> chips, suggest/apply autofill, or refine
// focused text fields by voice or text.

import { useCallback, useEffect, useRef, useState } from 'react';
import { AutofillBar } from '~/app/components/autofill-bar';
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
import { useAutofill } from '~/app/state/autofill';
import { useRun } from '~/app/state/run';
import { useSettings } from '~/app/state/settings';
import { MAX_SHOTS, useShots, type Shot } from '~/app/state/shots';
import { useVoiceInput } from '~/app/state/voice';
import { modelFor } from '~/llm/models';
import {
  AUTOFILL_WITHOUT_NOTE,
  autofillPrompt,
  DEBUG_INSTRUCTION,
  debugPrompt,
  refineFieldPrompt,
  SOLVE_WITHOUT_NOTE,
  solvePrompt,
  solveWithNote,
  withFieldSnapshot,
} from '~/llm/prompts';
import {
  extractAutofillPlan,
  extractPartialAutofillPlan,
  type DomSnapshot,
} from '~/shared/autofill';
import { extractGuidance, extractGuidanceMarks } from '~/shared/guidance';
import type {
  AckReply,
  ActiveFieldReply,
  RuntimeMessage,
  SnapshotReply,
  UiCommand,
} from '~/shared/protocol';
import { formatShortcutDisplay } from '~/shared/shortcuts';
import { textPart, type Turn } from '~/shared/types';

export interface SolveHandle {
  run(command: UiCommand): void;
}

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

export function SolveTab({
  active = true,
  onFollowUp,
  register,
}: {
  active?: boolean;
  onFollowUp(answer: string, nextPrompt?: string): void;
  register(handle: SolveHandle | null): void;
}): JSX.Element {
  const { settings, keys, update } = useSettings();
  const shots = useShots();
  const run = useRun();
  const autofill = useAutofill(settings, update);
  const [note, setNote] = useState('');
  const [answer, setAnswer] = useState('');
  const [nextActions, setNextActions] = useState<string[]>([]);
  const [circling, setCircling] = useState(false);
  const [refineStatus, setRefineStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [mode, setMode] = useState<'solve' | 'autofill' | 'debug'>('solve');
  const bodyRef = useRef<HTMLDivElement>(null);
  const lastMarksSig = useRef('');

  const model = modelFor(settings.models, settings.provider);
  const hasAnswer = answer.trim().length > 0;
  const running = run.status === 'running';
  const live = Boolean(run.text || run.reasoning);

  useEffect(() => {
    const body = bodyRef.current;
    if (!body || !running) return;
    const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 120;
    if (atBottom) body.scrollTop = body.scrollHeight;
  }, [run.text, running]);

  const { start: startRun, reset: resetRun, stop: stopRun } = run;
  const {
    clear: clearShots,
    capture: captureShot,
    addCroppedShot,
    parts: shotParts,
    latestSnapshot,
  } = shots;
  const {
    presentPlan,
    previewPlan,
    apply: applyAutofill,
    reset: resetAutofill,
  } = autofill;

  const voice = useVoiceInput({
    onTranscript: (text) => setNote(text),
    onFinal: (text) => setNote(text),
  });

  // listen for Circle-to-Select results when Solve is the active tab.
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

  const runTask = useCallback(
    async (trigger: 'solve' | 'autofill' = 'solve') => {
      if (running || shots.busy) return;
      const isAutofill = trigger === 'autofill';
      const wantSnapshot = isAutofill || settings.autofillMode !== 'off';

      let activeShots: Shot[] = shots.shots;
      let activeSnapshot: DomSnapshot | null = wantSnapshot ? latestSnapshot() : null;
      let domOnlyFast = false;

      if (!activeShots.length) {
        if (isAutofill && settings.autofillFastMode) {
          const liveSnap = await fetchLiveSnapshot();
          if (liveSnap && liveSnap.fields.length > 0 && (liveSnap.pageText?.length ?? 0) >= 40) {
            activeSnapshot = liveSnap;
            domOnlyFast = true;
          }
        }
        if (!domOnlyFast) {
          if (!settings.autoCapture && !isAutofill) return;
          const captured = await captureShot({ includeSnapshot: wantSnapshot });
          if (!captured) return;
          activeShots = [captured];
          activeSnapshot = wantSnapshot ? (captured.snapshot ?? null) : null;
        }
      } else if (isAutofill && !activeSnapshot) {
        activeSnapshot = await fetchLiveSnapshot();
      }

      setMode(trigger);
      setAnswer('');
      setNextActions([]);
      setRefineStatus(null);
      resetAutofill();
      lastMarksSig.current = '';
      chrome.runtime.sendMessage({ type: 'clear-guidance' } satisfies RuntimeMessage).catch(() => {});

      const includeAutofill = Boolean(activeSnapshot?.fields.length) && wantSnapshot;
      const hasFullViewportShot = activeShots.some((s) => !s.cropped);
      const includeSpatial = !isAutofill && hasFullViewportShot;
      const includeNextActions = !isAutofill;

      const snappedContext = activeShots
        .map((s) => s.snappedText)
        .filter((t): t is string => Boolean(t?.trim()))
        .join('\n');

      const baseInstruction = isAutofill ? AUTOFILL_WITHOUT_NOTE : SOLVE_WITHOUT_NOTE;
      const instructionWithSnap = snappedContext
        ? `${solveWithNote(note, baseInstruction)}\n\nSelected element text:\n${snappedContext}`
        : solveWithNote(note, baseInstruction);

      const userText = withFieldSnapshot(
        instructionWithSnap,
        includeAutofill ? activeSnapshot : null,
        {
          includePageText: domOnlyFast,
          profile: includeAutofill ? settings.autofillProfile : '',
        },
      );

      const turns: Turn[] = [
        { role: 'user', parts: [...shotParts(activeShots), textPart(userText)] },
      ];

      const system =
        isAutofill && includeAutofill && settings.autofillFastMode
          ? autofillPrompt({
              replyLanguage: settings.replyLanguage,
              codeLanguage: settings.codeLanguage,
              includeAutofill: true,
            })
          : solvePrompt({
              replyLanguage: settings.replyLanguage,
              codeLanguage: settings.codeLanguage,
              includeAutofill,
              includeSpatial,
              includeNextActions,
            });

      await startRun({
        system,
        turns,
        settings,
        keys,
        ...(isAutofill && settings.autofillFastMode ? { effortOverride: 'low' as const } : {}),
        onRawText(rawText) {
          pushMarksIfChanged(rawText, includeSpatial);
          if (!includeAutofill) return;
          const partial = extractPartialAutofillPlan(rawText, activeSnapshot);
          if (partial) previewPlan(partial, { force: isAutofill });
        },
        onFinish(result) {
          const guidance = extractGuidance(result.rawText);
          const extracted = extractAutofillPlan(result.rawText, activeSnapshot);
          setAnswer(guidance.displayText || extracted.displayText || result.text);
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
          void presentPlan(extracted.plan, {
            force: isAutofill,
            focusFirst: isAutofill && settings.autofillTabToAccept,
          });
          clearShots();
        },
      });
    },
    [
      running,
      shots.busy,
      shots.shots,
      settings,
      keys,
      latestSnapshot,
      captureShot,
      resetAutofill,
      note,
      shotParts,
      startRun,
      pushMarksIfChanged,
      previewPlan,
      presentPlan,
      clearShots,
    ],
  );

  const refineActiveField = useCallback(async () => {
    if (running || shots.busy) return;
    setRefineStatus(null);
    const instruction = note.trim() || 'Improve clarity, grammar, and conciseness.';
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

    setMode('solve');
    setNextActions([]);
    await startRun({
      system: refineFieldPrompt({ replyLanguage: settings.replyLanguage }),
      turns: [{ role: 'user', parts: [textPart(prompt)] }],
      settings,
      keys,
      effortOverride: 'low',
      async onFinish(result) {
        const rewritten = result.text.trim();
        setAnswer(rewritten);
        if (!rewritten) return;
        const applied = (await chrome.runtime
          .sendMessage({ type: 'replace-active-field', value: rewritten } satisfies RuntimeMessage)
          .catch(() => null)) as AckReply | null;
        if (applied?.ok) {
          setRefineStatus({ ok: true, text: `refined "${activeField.label || 'field'}" in place.` });
          setNote('');
        } else {
          setRefineStatus({
            ok: false,
            text: applied?.error || 'could not update the page field directly — copy from above.',
          });
        }
      },
    });
  }, [running, shots.busy, note, settings, keys, startRun]);

  const debug = useCallback(async () => {
    if (running || shots.busy || !hasAnswer) return;
    const wantSnapshot = settings.autofillMode !== 'off';

    let activeShots: Shot[] = shots.shots;
    let activeSnapshot: DomSnapshot | null = wantSnapshot ? latestSnapshot() : null;

    if (!activeShots.length) {
      if (!settings.autoCapture) return;
      const captured = await captureShot({ includeSnapshot: wantSnapshot });
      if (!captured) return;
      activeShots = [captured];
      activeSnapshot = wantSnapshot ? (captured.snapshot ?? null) : null;
    }

    setMode('debug');
    setNextActions([]);
    resetAutofill();
    lastMarksSig.current = '';
    chrome.runtime.sendMessage({ type: 'clear-guidance' } satisfies RuntimeMessage).catch(() => {});

    const previous = answer;
    const includeAutofill = Boolean(activeSnapshot?.fields.length) && wantSnapshot;
    const includeSpatial = activeShots.some((s) => !s.cropped);
    const debugText = withFieldSnapshot(
      DEBUG_INSTRUCTION,
      includeAutofill ? activeSnapshot : null,
      { profile: includeAutofill ? settings.autofillProfile : '' },
    );

    const turns: Turn[] = [
      { role: 'user', parts: [textPart('Here is the page or task I showed you earlier.')] },
      { role: 'assistant', parts: [textPart(previous)] },
      { role: 'user', parts: [...shotParts(activeShots), textPart(debugText)] },
    ];

    await startRun({
      system: debugPrompt({
        replyLanguage: settings.replyLanguage,
        codeLanguage: settings.codeLanguage,
        includeAutofill,
        includeSpatial,
        includeNextActions: true,
      }),
      turns,
      settings,
      keys,
      onRawText(rawText) {
        pushMarksIfChanged(rawText, includeSpatial);
      },
      onFinish(result) {
        const guidance = extractGuidance(result.rawText);
        const extracted = extractAutofillPlan(result.rawText, activeSnapshot);
        setAnswer(guidance.displayText || extracted.displayText || result.text);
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
        void presentPlan(extracted.plan);
        clearShots();
      },
    });
  }, [
    running,
    shots.busy,
    hasAnswer,
    settings,
    keys,
    shots.shots,
    latestSnapshot,
    captureShot,
    resetAutofill,
    answer,
    shotParts,
    startRun,
    pushMarksIfChanged,
    presentPlan,
    clearShots,
  ]);

  const handleAutofillAction = useCallback(() => {
    if (autofill.plan && !autofill.busy) {
      void applyAutofill();
      return;
    }
    void runTask('autofill');
  }, [autofill.plan, autofill.busy, applyAutofill, runTask]);

  const startOver = useCallback(() => {
    resetRun();
    clearShots();
    resetAutofill();
    setAnswer('');
    setNote('');
    setNextActions([]);
    setRefineStatus(null);
    setMode('solve');
    lastMarksSig.current = '';
    chrome.runtime.sendMessage({ type: 'clear-guidance' } satisfies RuntimeMessage).catch(() => {});
  }, [resetRun, clearShots, resetAutofill]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        if (autofill.plan && !autofill.busy && !running) {
          event.preventDefault();
          void applyAutofill();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [autofill.plan, autofill.busy, running, applyAutofill]);

  useEffect(() => {
    register({
      run(command) {
        if (command === 'capture') {
          void captureShot({ includeSnapshot: settings.autofillMode !== 'off' });
        } else if (command === 'circle') {
          void toggleCircleSelect();
        } else if (command === 'reset') {
          startOver();
        } else if (command === 'autofill') {
          handleAutofillAction();
        } else if (command === 'solve') {
          if (hasAnswer && !running) void debug();
          else void runTask('solve');
        }
      },
    });
    return () => register(null);
  }, [
    register,
    captureShot,
    toggleCircleSelect,
    settings.autofillMode,
    startOver,
    handleAutofillAction,
    runTask,
    debug,
    hasAnswer,
    running,
  ]);

  const solveReady = shots.shots.length > 0 || settings.autoCapture;
  const debugReady = hasAnswer && (shots.shots.length > 0 || settings.autoCapture);
  const solveKey = formatShortcutDisplay(settings.shortcuts.solve);
  const captureKey = formatShortcutDisplay(settings.shortcuts.capture);
  const circleKey = formatShortcutDisplay(settings.shortcuts.circleSelect);
  const autofillKey = formatShortcutDisplay(settings.shortcuts.autofill);
  const resetKey = formatShortcutDisplay(settings.shortcuts.reset);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5 p-2.5">
      <div className="flex shrink-0 flex-wrap items-center gap-1.5">
        <Button
          tone="plain"
          data-action="screenshot"
          onClick={() => void captureShot({ includeSnapshot: settings.autofillMode !== 'off' })}
          disabled={shots.busy || running}
          title={
            hasAnswer
              ? `capture error or feedback to debug (${captureKey})`
              : `capture tab screenshot (${captureKey})`
          }
        >
          {shots.busy ? <Spinner /> : null}
          <span>{hasAnswer ? 'screenshot error' : 'screenshot'}</span>
        </Button>

        <Button
          tone={circling ? 'accent' : 'plain'}
          data-action="circle"
          onClick={() => void toggleCircleSelect()}
          disabled={shots.busy || running}
          title={`circle or drag any area on the page to crop (${circleKey})`}
        >
          <span>{circling ? 'cancel circle' : 'circle'}</span>
        </Button>

        {hasAnswer ? (
          <Button
            tone="accent"
            data-action="debug"
            onClick={() => void debug()}
            disabled={running || shots.busy || !debugReady}
            title={
              shots.shots.length
                ? `send error screenshot to fix answer (${solveKey})`
                : settings.autoCapture
                  ? `capture current tab & fix answer (${solveKey})`
                  : 'capture the error or feedback first'
            }
          >
            debug
          </Button>
        ) : (
          <Button
            tone="accent"
            data-action="solve"
            onClick={() => void runTask('solve')}
            disabled={running || shots.busy || !solveReady}
            title={
              shots.shots.length
                ? `solve captured screenshots (${solveKey})`
                : settings.autoCapture
                  ? `capture tab & solve (${solveKey})`
                  : 'take a screenshot first'
            }
          >
            solve
          </Button>
        )}

        <Button
          tone="plain"
          data-action="autofill"
          onClick={() => void runTask('autofill')}
          disabled={running || shots.busy || autofill.busy}
          title={`read this tab and suggest autofill actions (${autofillKey} works directly on any page)`}
        >
          <span>autofill</span>
        </Button>

        {running ? (
          <Button tone="quiet" onClick={stopRun}>
            stop
          </Button>
        ) : (
          <Button
            tone="quiet"
            onClick={startOver}
            disabled={
              !shots.shots.length && !hasAnswer && !note && !autofill.plan && !autofill.canUndo
            }
            title={`clear screenshots, suggestions, and answer (${resetKey})`}
          >
            start over
          </Button>
        )}
      </div>

      <ShotStrip
        shots={shots.shots}
        onRemove={shots.remove}
        label={hasAnswer ? 'error screenshots for debugging' : 'page screenshots'}
      />

      {!hasAnswer ? (
        <div className="flex shrink-0 items-center gap-1.5">
          <input
            className={`${INPUT_CLASSES} min-w-0 flex-1`}
            value={note}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !running && !shots.busy && solveReady) {
                event.preventDefault();
                void runTask('solve');
              }
            }}
            placeholder={
              voice.listening ? 'listening… release mic when done' : 'optional: what to answer, write, or refine'
            }
            aria-label="optional instructions or hint"
            disabled={running}
          />
          {voice.supported ? (
            <Button
              tone={voice.listening ? 'accent' : 'plain'}
              size="sm"
              data-action="solve-mic"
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
            tone="quiet"
            size="sm"
            data-action="refine-field"
            disabled={running || shots.busy}
            onClick={() => void refineActiveField()}
            title="rewrite the focused text field on the page using your instruction"
          >
            refine
          </Button>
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
                  <Kbd>{solveKey}</Kbd>
                  <span>to solve</span>
                </>
              ) : settings.autoCapture ? (
                <>
                  <Kbd>{autofillKey}</Kbd>
                  <span>autofill</span>
                  <span aria-hidden="true">·</span>
                  <Kbd>{circleKey}</Kbd>
                  <span>circle</span>
                  <span aria-hidden="true">·</span>
                  <Kbd>{solveKey}</Kbd>
                  <span>solve</span>
                </>
              ) : (
                <>
                  <Kbd>{captureKey}</Kbd>
                  <span>capture</span>
                  <span aria-hidden="true">·</span>
                  <Kbd>{solveKey}</Kbd>
                  <span>solve</span>
                </>
              )
            }
          >
            {shots.shots.length
              ? `${shots.shots.length} screenshot${shots.shots.length > 1 ? 's' : ''} ready — hit solve or autofill.`
              : settings.autoCapture
                ? `hit solve, circle an area, autofill directly, or hold mic to speak.`
                : `screenshot or circle the page, up to ${MAX_SHOTS} times, then hit solve.`}
          </Empty>
        ) : null}

        {run.reasoning ? (
          <ThinkingDisclosure reasoning={run.reasoning} streaming={running && !run.text} />
        ) : null}

        {run.text ? <Markdown>{run.text}</Markdown> : null}

        {running && !run.text ? (
          <AnswerSkeleton
            label={
              mode === 'debug'
                ? 'looking at what went wrong…'
                : mode === 'autofill'
                  ? 'reading fields and drafting autofill…'
                  : 'reading the screen…'
            }
          />
        ) : null}
      </div>

      {hasAnswer && !running && nextActions.length > 0 ? (
        <div className="flex shrink-0 flex-wrap gap-1.5" data-next-actions>
          {nextActions.map((chip) => (
            <button
              key={chip}
              type="button"
              onClick={() => onFollowUp(answer, chip)}
              className="cursor-pointer rounded-md border border-border bg-elevated px-2 py-1 text-[11px] text-muted transition-colors hover:border-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {chip}
            </button>
          ))}
        </div>
      ) : null}

      <AutofillBar
        autofill={autofill}
        tabToAccept={settings.autofillTabToAccept}
        overlayOpacity={settings.autofillOverlayOpacity}
        acceptShortcut={settings.shortcuts.acceptSuggestion}
      />

      <UsageLine usage={run.usage} price={run.price} model={model} />

      {hasAnswer && !running ? (
        <div className="flex shrink-0 items-center justify-between gap-2 pt-0.5">
          <span className="text-[11px] text-subtle">
            {shots.shots.length
              ? 'ready to debug.'
              : settings.autoCapture
                ? 'wrong result? hit debug to re-read this tab.'
                : 'wrong result? screenshot the error to debug.'}
          </span>
          <Button tone="quiet" size="sm" onClick={() => onFollowUp(answer)}>
            ask a follow-up →
          </Button>
        </div>
      ) : null}
    </div>
  );
}
