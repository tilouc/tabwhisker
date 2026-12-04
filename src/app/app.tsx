// the window's shell: title bar, accessible tabs, opacity, and the plumbing
// back to the content script that actually moves and resizes us.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Button, Note } from '~/app/components/bits';
import { ChatTab, type ChatSeed } from '~/app/tabs/chat';
import { SettingsTab } from '~/app/tabs/settings';
import { SolveTab, type SolveHandle } from '~/app/tabs/solve';
import { useSettings } from '~/app/state/settings';
import { groundingTurns, quoteSelection } from '~/llm/prompts';
import { hasKey } from '~/llm/models';
import { DEFAULT_GEOMETRY, MIN_OPACITY } from '~/shared/settings';
import { formatShortcutDisplay, matchesShortcut } from '~/shared/shortcuts';
import {
  FRAME_CHANNEL,
  isHostMessage,
  type FrameMessage,
  type GestureMode,
  type Pending,
  type RuntimeMessage,
  type TriggeredShortcutAction,
} from '~/shared/protocol';

type TabId = 'solve' | 'chat' | 'settings';

const TABS: { id: TabId; label: string }[] = [
  { id: 'solve', label: 'solve' },
  { id: 'chat', label: 'chat' },
  { id: 'settings', label: 'settings' },
];

function toHost(message: FrameMessage): void {
  // parent page origin can be any http(s) site, so '*' is required upward;
  // messages contain only non-sensitive window geometry/gesture commands.
  window.parent.postMessage(message, '*');
}

/**
 * runs a drag or a resize and reports the offset to the content script that
 * owns the window. screen coordinates match across the iframe boundary.
 */
function startGesture(event: ReactPointerEvent<HTMLElement>, mode: GestureMode): void {
  if (event.button !== 0) return;
  const handle = event.currentTarget;
  const originX = event.screenX;
  const originY = event.screenY;

  handle.setPointerCapture(event.pointerId);
  toHost({ channel: FRAME_CHANNEL, type: 'gesture-start', mode });

  const onMove = (move: PointerEvent): void => {
    if (move.pointerId !== event.pointerId) return;
    toHost({
      channel: FRAME_CHANNEL,
      type: 'gesture-move',
      dx: move.screenX - originX,
      dy: move.screenY - originY,
    });
  };

  const onDone = (end: PointerEvent): void => {
    if (end.pointerId !== event.pointerId) return;
    handle.removeEventListener('pointermove', onMove);
    handle.removeEventListener('pointerup', onDone);
    handle.removeEventListener('pointercancel', onDone);
    toHost({ channel: FRAME_CHANNEL, type: 'gesture-end' });
  };

  handle.addEventListener('pointermove', onMove);
  handle.addEventListener('pointerup', onDone);
  handle.addEventListener('pointercancel', onDone);
}

function MicPermissionHelper(): JSX.Element {
  const [status, setStatus] = useState<'idle' | 'granted' | 'denied'>('idle');
  const [detail, setDetail] = useState('');

  const request = useCallback(async () => {
    setDetail('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      setStatus('granted');
      setTimeout(() => window.close(), 900);
    } catch (err) {
      setStatus('denied');
      setDetail(err instanceof Error ? err.message : 'microphone access was blocked.');
    }
  }, []);

  useEffect(() => {
    void request();
  }, [request]);

  return (
    <div className="flex h-screen flex-col items-center justify-center gap-3 bg-surface p-6 text-center text-foreground">
      <p className="m-0 text-sm font-semibold">tabwhisker microphone access</p>
      <p className="m-0 max-w-xs text-xs text-muted">
        {status === 'granted'
          ? 'microphone enabled — closing this tab. hold the mic button in tabwhisker to speak.'
          : 'chrome requires granting microphone permission once on the extension page.'}
      </p>
      {detail ? <Note tone="bad">{detail}</Note> : null}
      {status !== 'granted' ? (
        <Button tone="accent" onClick={() => void request()}>
          allow microphone
        </Button>
      ) : null}
    </div>
  );
}

export function App(): JSX.Element {
  const isMicHelper =
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('mic') === '1';
  if (isMicHelper) return <MicPermissionHelper />;
  return <TabwhiskerShell />;
}

function TabwhiskerShell(): JSX.Element {
  const { settings, keys, loaded } = useSettings();
  const [tab, setTab] = useState<TabId>('solve');
  const [opacity, setOpacity] = useState(DEFAULT_GEOMETRY.opacity);
  const [guidanceCount, setGuidanceCount] = useState(0);
  const [seed, setSeed] = useState<ChatSeed>({ nonce: 0 });
  const solveRef = useRef<SolveHandle | null>(null);
  const tabRefs = useRef<Record<TabId, HTMLButtonElement | null>>({
    solve: null,
    chat: null,
    settings: null,
  });

  const register = useCallback((handle: SolveHandle | null) => {
    solveRef.current = handle;
  }, []);

  // ------------------------------------------------- the host content script

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      if (event.source !== window.parent) return;
      const message: unknown = event.data;
      if (!isHostMessage(message)) return;
      if (message.type === 'geometry') setOpacity(message.geometry.opacity);
    };
    window.addEventListener('message', onMessage);
    toHost({ channel: FRAME_CHANNEL, type: 'ready' });
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // ------------------------------------------------------- queued-up work

  const drain = useCallback(async () => {
    const pending = (await chrome.runtime
      .sendMessage({ type: 'panel-ready' } satisfies RuntimeMessage)
      .catch(() => null)) as Pending | null;
    if (!pending) return;

    if (pending.quote) {
      const { text, pageTitle, pageUrl } = pending.quote;
      setTab('chat');
      setSeed((current) => ({
        nonce: current.nonce + 1,
        draft: quoteSelection(text, pageTitle, pageUrl),
      }));
    }
    for (const command of pending.commands) {
      if (
        command === 'capture' ||
        command === 'solve' ||
        command === 'autofill' ||
        command === 'reset'
      ) {
        setTab('solve');
      }
      setTimeout(() => solveRef.current?.run(command), 0);
    }
  }, []);

  useEffect(() => {
    void drain();
    const onRuntime = (message: RuntimeMessage): undefined => {
      if (message.type === 'ui-poke') void drain();
      else if (message.type === 'guidance-state') setGuidanceCount(message.count);
      return undefined;
    };
    chrome.runtime.onMessage.addListener(onRuntime);
    return () => chrome.runtime.onMessage.removeListener(onRuntime);
  }, [drain]);

  // mirror user-customized modifier shortcuts inside the iframe too so they work
  // regardless of whether focus is on the host page or inside the floating window.
  useEffect(() => {
    const actions: readonly TriggeredShortcutAction[] = [
      'autofill',
      'circleSelect',
      'toggleWindow',
      'solve',
      'capture',
      'reset',
      'undoAutofill',
    ];
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.repeat) return;
      if (!event.ctrlKey && !event.altKey && !event.metaKey) return;
      if (document.querySelector('[data-shortcut][aria-pressed="true"]')) return;
      for (const action of actions) {
        const binding = settings.shortcuts[action];
        if (binding && matchesShortcut(event, binding)) {
          event.preventDefault();
          event.stopImmediatePropagation();
          chrome.runtime
            .sendMessage({ type: 'shortcut-triggered', action } satisfies RuntimeMessage)
            .catch(() => {});
          return;
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [settings.shortcuts]);

  // ------------------------------------------------------------- follow-up

  const followUp = useCallback((answer: string, nextPrompt?: string) => {
    setTab('chat');
    setSeed((current) => ({
      nonce: current.nonce + 1,
      grounding: groundingTurns(answer),
      ...(nextPrompt ? { draft: nextPrompt, autoSend: true } : {}),
    }));
  }, []);

  const clearGuidanceMarks = useCallback(() => {
    setGuidanceCount(0);
    chrome.runtime.sendMessage({ type: 'clear-guidance' } satisfies RuntimeMessage).catch(() => {});
  }, []);

  // ------------------------------------------------------------------ chrome

  const changeOpacity = useCallback((value: number) => {
    setOpacity(value);
    toHost({ channel: FRAME_CHANNEL, type: 'set-opacity', opacity: value });
  }, []);

  const onTabKeyDown = useCallback((event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    let nextIndex: number | null = null;
    if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length;
    else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') nextIndex = 0;
    else if (event.key === 'End') nextIndex = TABS.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    const nextTab = TABS[nextIndex]!.id;
    setTab(nextTab);
    tabRefs.current[nextTab]?.focus();
  }, []);

  const needsKey = loaded && !hasKey(keys, settings.provider);
  const opacityPct = Math.round(opacity * 100);

  return (
    <div className="flex h-full flex-col bg-surface text-foreground">
      <header
        data-titlebar
        className="flex shrink-0 cursor-grab items-center gap-2 border-b border-header-border bg-header px-2.5 py-1.5 select-none active:cursor-grabbing"
        onPointerDown={(event) => {
          if ((event.target as HTMLElement).closest('button, input, a')) return;
          startGesture(event, 'move');
        }}
      >
        {guidanceCount > 0 ? (
          <button
            type="button"
            data-clear-marks
            onClick={clearGuidanceMarks}
            title="clear spatial highlights on the page"
            className="cursor-pointer rounded-md border border-white/20 bg-white/10 px-2 py-0.5 text-[10.5px] font-medium text-header-ink transition-colors hover:bg-white/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            clear marks ({guidanceCount})
          </button>
        ) : null}

        <label
          data-opacity-control
          className="ml-auto flex items-center gap-1.5"
          title={`window opacity (${opacityPct}%)`}
        >
          <span className="text-[10.5px] tabular-nums text-header-muted/85">{opacityPct}%</span>
          <input
            type="range"
            min={MIN_OPACITY}
            max={1}
            step={0.05}
            value={opacity}
            onChange={(event) => changeOpacity(Number(event.target.value))}
            aria-label="window opacity"
            aria-valuetext={`${opacityPct}%`}
            className="w-[68px] cursor-pointer accent-accent"
          />
        </label>

        <button
          type="button"
          data-close
          className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md border-0 bg-transparent text-[16px] leading-none text-header-muted transition-colors duration-150 hover:bg-white/15 hover:text-header-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          onClick={() => toHost({ channel: FRAME_CHANNEL, type: 'close' })}
          aria-label="hide the window"
          title={`hide (${formatShortcutDisplay(settings.shortcuts.toggleWindow)} brings it back)`}
        >
          ×
        </button>
      </header>

      <div
        role="tablist"
        aria-label="tabwhisker sections"
        className="flex shrink-0 gap-1 bg-header-subtle px-2 pt-1"
      >
        {TABS.map((entry, index) => {
          const active = entry.id === tab;
          return (
            <button
              key={entry.id}
              ref={(node) => {
                tabRefs.current[entry.id] = node;
              }}
              id={`tab-${entry.id}`}
              type="button"
              role="tab"
              aria-selected={active}
              aria-controls={`panel-${entry.id}`}
              tabIndex={active ? 0 : -1}
              data-tab={entry.id}
              className={`relative flex cursor-pointer items-center gap-1.5 rounded-t-[10px] border-0 px-3 py-1.5 text-[12px] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset ${
                active
                  ? 'bg-surface font-semibold text-foreground shadow-[inset_0_2px_0_var(--tw-accent)]'
                  : 'bg-transparent text-header-muted hover:bg-white/10 hover:text-header-ink'
              }`}
              onClick={() => setTab(entry.id)}
              onKeyDown={(event) => onTabKeyDown(event, index)}
            >
              <span>{entry.label}</span>
              {entry.id === 'settings' && needsKey ? (
                <>
                  <span className="h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
                  <span className="sr-only">api key required</span>
                </>
              ) : null}
            </button>
          );
        })}
      </div>

      <main className="relative flex min-h-0 flex-1 flex-col">
        {!loaded ? (
          <div className="flex flex-1 flex-col gap-3 p-3 animate-pulse motion-reduce:animate-none" aria-busy="true">
            <div className="flex gap-2">
              <div className="h-7 w-24 rounded-lg bg-elevated" />
              <div className="h-7 w-16 rounded-lg bg-elevated" />
            </div>
            <div className="h-8 w-full rounded-lg bg-elevated" />
            <div className="mt-4 space-y-2">
              <div className="h-3 w-3/4 rounded bg-elevated" />
              <div className="h-3 w-1/2 rounded bg-elevated" />
            </div>
          </div>
        ) : (
          <>
            {needsKey && tab !== 'settings' ? (
              <div className="shrink-0 px-2.5 pt-2">
                <Note tone="bad">
                  no api key yet.{' '}
                  <button
                    type="button"
                    className="cursor-pointer border-0 bg-transparent p-0 font-medium text-accent underline underline-offset-2 transition-colors duration-150 hover:text-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    onClick={() => setTab('settings')}
                  >
                    add one in settings
                  </button>
                  .
                </Note>
              </div>
            ) : null}

            {/* solve and chat stay mounted so switching never drops screenshots or messages. */}
            <div
              id="panel-solve"
              role="tabpanel"
              aria-labelledby="tab-solve"
              hidden={tab !== 'solve'}
              className={tab === 'solve' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}
            >
              <SolveTab active={tab === 'solve'} onFollowUp={followUp} register={register} />
            </div>
            <div
              id="panel-chat"
              role="tabpanel"
              aria-labelledby="tab-chat"
              hidden={tab !== 'chat'}
              className={tab === 'chat' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}
            >
              <ChatTab active={tab === 'chat'} seed={seed} />
            </div>
            {tab === 'settings' ? (
              <div
                id="panel-settings"
                role="tabpanel"
                aria-labelledby="tab-settings"
                className="flex min-h-0 flex-1 flex-col"
              >
                <SettingsTab />
              </div>
            ) : null}
          </>
        )}
      </main>

      <div
        data-resize
        className="tw-resize-grip absolute right-0 bottom-0 h-4 w-4 cursor-nwse-resize opacity-70 transition-opacity duration-150 hover:opacity-100"
        onPointerDown={(event) => startGesture(event, 'resize')}
        title="drag to resize"
        aria-hidden="true"
      />
    </div>
  );
}
