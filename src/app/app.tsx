// the window's shell: title bar, tabs, opacity, and the plumbing back to the
// content script that actually moves and resizes us.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { ChatTab, type ChatSeed } from '~/app/tabs/chat';
import { SettingsTab } from '~/app/tabs/settings';
import { SolveTab, type SolveHandle } from '~/app/tabs/solve';
import { useSettings } from '~/app/state/settings';
import { groundingTurns, quoteSelection } from '~/llm/prompts';
import { hasKey } from '~/llm/models';
import { DEFAULT_GEOMETRY, MIN_OPACITY } from '~/shared/settings';
import {
  FRAME_CHANNEL,
  isHostMessage,
  type FrameMessage,
  type GestureMode,
  type Pending,
  type RuntimeMessage,
} from '~/shared/protocol';

type TabId = 'solve' | 'chat' | 'settings';

const TABS: { id: TabId; label: string }[] = [
  { id: 'solve', label: 'solve' },
  { id: 'chat', label: 'chat' },
  { id: 'settings', label: 'settings' },
];

function toHost(message: FrameMessage): void {
  window.parent.postMessage(message, '*');
}

/**
 * runs a drag or a resize and reports the offset to the content script that
 * owns the window.
 *
 * the ui has to drive this itself. pressing the mouse inside an iframe gives
 * that iframe an implicit pointer capture for the rest of the gesture, so the
 * page around it never receives the moves — the host cannot follow the pointer
 * even though it is the one that can move the window. screen coordinates are
 * used because they mean the same thing on both sides of the frame boundary,
 * whatever the window has been moved to meanwhile.
 */
function startGesture(event: ReactPointerEvent<HTMLElement>, mode: GestureMode): void {
  if (event.button !== 0) return;
  const handle = event.currentTarget;
  const originX = event.screenX;
  const originY = event.screenY;

  // with the pointer captured here, every move and the release come back to
  // this element even once the cursor has left the window entirely.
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

export function App(): JSX.Element {
  const { settings, keys, loaded } = useSettings();
  const [tab, setTab] = useState<TabId>('solve');
  const [opacity, setOpacity] = useState(DEFAULT_GEOMETRY.opacity);
  const [seed, setSeed] = useState<ChatSeed>({ nonce: 0 });
  const solveRef = useRef<SolveHandle | null>(null);

  const register = useCallback((handle: SolveHandle | null) => {
    solveRef.current = handle;
  }, []);

  // ------------------------------------------------- the host content script

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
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
      if (command === 'capture' || command === 'solve' || command === 'reset') setTab('solve');
      // the solve tab may be mounting this very tick; let it settle first.
      setTimeout(() => solveRef.current?.run(command), 0);
    }
  }, []);

  useEffect(() => {
    void drain();
    const onRuntime = (message: RuntimeMessage): undefined => {
      if (message.type === 'ui-poke') void drain();
      return undefined;
    };
    chrome.runtime.onMessage.addListener(onRuntime);
    return () => chrome.runtime.onMessage.removeListener(onRuntime);
  }, [drain]);

  // ------------------------------------------------------------- follow-up

  const followUp = useCallback((answer: string) => {
    setTab('chat');
    setSeed((current) => ({ nonce: current.nonce + 1, grounding: groundingTurns(answer) }));
  }, []);

  // ------------------------------------------------------------------ chrome

  const changeOpacity = useCallback((value: number) => {
    setOpacity(value);
    toHost({ channel: FRAME_CHANNEL, type: 'set-opacity', opacity: value });
  }, []);

  const needsKey = loaded && !hasKey(keys, settings.provider);

  return (
    <div className="tw-shell">
      <header
        className="tw-titlebar"
        onPointerDown={(event) => {
          // only a plain drag on the bar itself; buttons handle their own clicks.
          if ((event.target as HTMLElement).closest('button, input, a')) return;
          startGesture(event, 'move');
        }}
      >
        <span className="tw-chip">
          <img src="icons/icon-128.png" alt="" />
        </span>
        <span className="tw-name">tabwhisker</span>

        <label className="tw-opacity" title="window opacity">
          <input
            type="range"
            min={MIN_OPACITY}
            max={1}
            step={0.05}
            value={opacity}
            onChange={(event) => changeOpacity(Number(event.target.value))}
            aria-label="window opacity"
          />
        </label>

        <button
          type="button"
          className="tw-close"
          onClick={() => toHost({ channel: FRAME_CHANNEL, type: 'close' })}
          aria-label="hide the window"
          title="hide (the shortcut brings it back)"
        >
          ×
        </button>
      </header>

      <nav className="tw-tabs">
        {TABS.map((entry) => (
          <button
            key={entry.id}
            type="button"
            className={entry.id === tab ? 'tw-tabbtn tw-tabbtn-on' : 'tw-tabbtn'}
            onClick={() => setTab(entry.id)}
          >
            {entry.label}
            {entry.id === 'settings' && needsKey ? <span className="tw-dot" /> : null}
          </button>
        ))}
      </nav>

      <main className="tw-main">
        {needsKey && tab !== 'settings' ? (
          <div className="tw-tab">
            <div className="tw-note tw-note-bad">
              no api key yet.{' '}
              <button type="button" className="tw-inline-btn" onClick={() => setTab('settings')}>
                add one in settings
              </button>
              .
            </div>
          </div>
        ) : null}

        {/* both tabs stay mounted, so switching does not throw away a
            conversation or a set of screenshots. */}
        <div hidden={tab !== 'solve'} className="tw-pane">
          <SolveTab onFollowUp={followUp} register={register} />
        </div>
        <div hidden={tab !== 'chat'} className="tw-pane">
          <ChatTab seed={seed} />
        </div>
        {tab === 'settings' ? (
          <div className="tw-pane">
            <SettingsTab />
          </div>
        ) : null}
      </main>

      <div
        className="tw-resize"
        onPointerDown={(event) => startGesture(event, 'resize')}
        title="drag to resize"
        aria-hidden="true"
      />
    </div>
  );
}
