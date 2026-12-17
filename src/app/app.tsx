// the window's shell: title bar, accessible tabs, opacity, and the plumbing
// back to the content script that actually moves and resizes us.

import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { Button, Note } from '~/app/components/bits';
import {
  IconChat,
  IconClose,
  IconMoon,
  IconResizeCorner,
  IconSettings,
  IconSun,
} from '~/app/components/icons';
import { AgentTab, type AgentSeed, type SolveHandle } from '~/app/tabs/agent';
import { preloadSettingsAndKeys, SettingsProvider, useSettings } from '~/app/state/settings';
import { BUILD_ID, isStaleWorkerBuild } from '~/shared/build-id';
import { quoteSelection } from '~/llm/prompts';
import { hasKey } from '~/llm/models';
import { t, type I18nKey, type UiLanguage } from '~/shared/i18n';
import { DEFAULT_GEOMETRY, loadSettings, MIN_OPACITY } from '~/shared/settings';
import { formatShortcutDisplay, matchesShortcut } from '~/shared/shortcuts';
import {
  FRAME_CHANNEL,
  isHostMessage,
  isValidMountNonce,
  type FrameMessage,
  type GestureMode,
  type PageStatusReply,
  type PanelReadyReply,
  type Pending,
  type RuntimeMessage,
  type TriggeredShortcutAction,
} from '~/shared/protocol';
import type { PageGuardDecision } from '~/shared/site-guard';
import {
  emptyTabSession,
  hydrateTabSessionFromRaw,
  loadTabSession,
  patchTabSession,
  type TabSessionState,
} from '~/shared/tab-session';

const SettingsTab = lazy(() =>
  import('~/app/tabs/settings').then((mod) => ({ default: mod.SettingsTab })),
);

type TabId = 'agent' | 'settings';

const TABS: { id: TabId; labelKey: I18nKey }[] = [
  { id: 'agent', labelKey: 'tab.agent' },
  { id: 'settings', labelKey: 'tab.settings' },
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
  const [lang, setLang] = useState<UiLanguage>('en');
  const [status, setStatus] = useState<'idle' | 'granted' | 'denied'>('idle');
  const [detail, setDetail] = useState('');

  useEffect(() => {
    void loadSettings()
      .then((loaded) => setLang(loaded.uiLanguage))
      .catch(() => {});
  }, []);

  const request = useCallback(async () => {
    setDetail('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((track) => track.stop());
      setStatus('granted');
      chrome.runtime.sendMessage({ type: 'mic-permission-granted' } satisfies RuntimeMessage).catch(() => {});
      setTimeout(() => window.close(), 700);
    } catch (err) {
      setStatus('denied');
      setDetail(err instanceof Error ? err.message : t(lang, 'header.micBlocked'));
    }
  }, [lang]);

  useEffect(() => {
    void request();
  }, [request]);

  return (
    <div className="flex h-screen flex-col items-center justify-center gap-3 bg-surface p-6 text-center text-foreground">
      <p className="tw-display m-0 text-md font-semibold">{t(lang, 'header.micTitle')}</p>
      <p className="m-0 max-w-xs text-xs text-muted">
        {status === 'granted' ? t(lang, 'header.micGranted') : t(lang, 'header.micPrompt')}
      </p>
      {detail ? <Note tone="bad">{detail}</Note> : null}
      {status !== 'granted' ? (
        <Button tone="accent" onClick={() => void request()}>
          {t(lang, 'header.micButton')}
        </Button>
      ) : null}
    </div>
  );
}

function clampOpacity(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_GEOMETRY.opacity;
  return Math.max(MIN_OPACITY, Math.min(1, value));
}

function isFramedWindow(): boolean {
  try {
    return typeof window !== 'undefined' && window.top !== window;
  } catch {
    return true;
  }
}

type FrameAuthResult =
  | {
      status: 'authorized';
      initialOpacity: number;
      initialPending: Pending | null;
      tabId: number | null;
      initialSession: TabSessionState;
    }
  | { status: 'denied' };

let framedAuthPromise: Promise<FrameAuthResult> | null = null;

function maybeReloadStaleWorker(workerBuildId: string | undefined): boolean {
  if (!isStaleWorkerBuild(BUILD_ID, workerBuildId)) return false;
  if (typeof chrome === 'undefined' || typeof chrome.runtime?.reload !== 'function') {
    return false;
  }
  try {
    const key = 'tw-reloaded-build';
    if (window.localStorage.getItem(key) === BUILD_ID) return false;
    window.localStorage.setItem(key, BUILD_ID);
  } catch {
    // Ignore storage failures and proceed with a single runtime reload.
  }
  chrome.runtime.reload();
  return true;
}

/**
 * verifies that a framed panel.html was genuinely mounted by our own content
 * script (inside its closed shadow root) rather than clickjacked or embedded by
 * an untrusted web page, and hydrates the owning tab's persisted session state
 * before the first UI frame paints.
 */
function authenticateFramedMount(): Promise<FrameAuthResult> {
  if (framedAuthPromise) return framedAuthPromise;
  framedAuthPromise = new Promise<FrameAuthResult>((resolve) => {
    let settled = false;
    let verifying = false;
    let attempts = 0;
    const triedNonces = new Set<string>();
    const retryTimers: number[] = [];

    const finish = (result: FrameAuthResult): void => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMessage);
      window.clearTimeout(timer);
      for (const id of retryTimers) window.clearTimeout(id);
      resolve(result);
    };

    const timer = window.setTimeout(() => finish({ status: 'denied' }), 8000);

    const onMessage = (event: MessageEvent): void => {
      if (settled || verifying) return;
      if (event.source !== window.parent) return;
      const message: unknown = event.data;
      if (!isHostMessage(message)) return;
      if (!isValidMountNonce(message.mountNonce)) return;
      if (triedNonces.has(message.mountNonce)) {
        // Parent replayed a rejected/forged nonce -> deny immediately.
        finish({ status: 'denied' });
        return;
      }
      triedNonces.add(message.mountNonce);
      attempts += 1;
      verifying = true;
      const initialOpacity = clampOpacity(message.geometry.opacity);
      void chrome.runtime
        .sendMessage({
          type: 'panel-ready',
          mountNonce: message.mountNonce,
        } satisfies RuntimeMessage)
        .then(async (reply) => {
          if (settled) return;
          const parsed = reply as PanelReadyReply | null;
          if (parsed && parsed.authorized === true) {
            if (maybeReloadStaleWorker(parsed.buildId)) return;
            const tabId = typeof parsed.tabId === 'number' ? parsed.tabId : null;
            const initialSession =
              'session' in parsed
                ? hydrateTabSessionFromRaw(tabId, parsed.session)
                : await loadTabSession(tabId).catch(() => emptyTabSession());
            finish({
              status: 'authorized',
              initialOpacity,
              initialPending: parsed,
              tabId,
              initialSession,
            });
          } else if (attempts < 2) {
            // One automatic retry in case the service worker restarted between
            // register-panel-mount and panel-ready; hostile frames still fail.
            verifying = false;
            toHost({ channel: FRAME_CHANNEL, type: 'ready' });
          } else {
            finish({ status: 'denied' });
          }
        })
        .catch(() => {
          if (settled) return;
          if (attempts < 2) {
            verifying = false;
            toHost({ channel: FRAME_CHANNEL, type: 'ready' });
          } else {
            finish({ status: 'denied' });
          }
        });
    };

    window.addEventListener('message', onMessage);
    toHost({ channel: FRAME_CHANNEL, type: 'ready' });
    // Re-ping briefly in case the host page main thread was busy during initial mount.
    retryTimers.push(
      window.setTimeout(() => {
        if (!settled && !verifying && attempts === 0) {
          toHost({ channel: FRAME_CHANNEL, type: 'ready' });
        }
      }, 350),
      window.setTimeout(() => {
        if (!settled && !verifying && attempts === 0) {
          toHost({ channel: FRAME_CHANNEL, type: 'ready' });
        }
      }, 1200),
    );
  });
  return framedAuthPromise;
}

// Kick off settings/keys storage reads AND framed mount auth immediately at
// module evaluation time (before React finishes mounting) so both complete in
// parallel with zero waterfall and zero skeleton flash.
if (typeof window !== 'undefined') {
  const params = new URLSearchParams(window.location.search);
  const isMicQuery = params.get('mic') === '1';
  const isOffscreenMic = params.get('offscreen') === 'mic';
  if (!isMicQuery && !isOffscreenMic) {
    preloadSettingsAndKeys();
    if (isFramedWindow()) {
      void authenticateFramedMount();
    }
  }
}

async function resolveStandaloneSession(): Promise<{
  tabId: number | null;
  initialSession: TabSessionState;
}> {
  let tabId: number | null = null;
  try {
    const current = await chrome.tabs?.getCurrent?.();
    if (typeof current?.id === 'number') tabId = current.id;
  } catch {
    // ignore outside extension tab context
  }
  const initialSession = await loadTabSession(tabId).catch(() => emptyTabSession());
  return { tabId, initialSession };
}

function UnauthorizedFrameNotice(): JSX.Element {
  const [lang, setLang] = useState<UiLanguage>('en');

  useEffect(() => {
    void loadSettings()
      .then((loaded) => setLang(loaded.uiLanguage))
      .catch(() => {});
  }, []);

  return (
    <div
      data-unauthorized-frame
      className="flex h-screen flex-col items-center justify-center gap-2 bg-surface p-6 text-center text-foreground"
    >
      <p className="tw-display m-0 text-sm font-semibold">{t(lang, 'header.blockedTitle')}</p>
      <p className="m-0 max-w-xs text-2xs text-muted">{t(lang, 'header.blockedBody')}</p>
    </div>
  );
}

export function App(): JSX.Element {
  const isFramed = isFramedWindow();
  const isMicHelper =
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('mic') === '1';

  const [auth, setAuth] = useState<FrameAuthResult | { status: 'pending' }>(() => ({
    status: 'pending',
  }));

  useEffect(() => {
    if (isMicHelper) return;
    let alive = true;
    if (isFramed) {
      void authenticateFramedMount().then((result) => {
        if (alive) setAuth(result);
      });
    } else {
      void resolveStandaloneSession().then(({ tabId, initialSession }) => {
        if (alive) {
          setAuth({
            status: 'authorized',
            initialOpacity: DEFAULT_GEOMETRY.opacity,
            initialPending: null,
            tabId,
            initialSession,
          });
        }
      });
    }
    return () => {
      alive = false;
    };
  }, [isFramed, isMicHelper]);

  if (isMicHelper) {
    if (isFramed) return <UnauthorizedFrameNotice />;
    return <MicPermissionHelper />;
  }

  if (auth.status === 'pending') {
    return <div className="h-full bg-surface" aria-busy="true" />;
  }
  if (auth.status === 'denied') {
    return <UnauthorizedFrameNotice />;
  }

  return (
    <SettingsProvider>
      <TabwhiskerShell
        isFramed={isFramed}
        initialOpacity={auth.initialOpacity}
        initialPending={auth.initialPending}
        tabId={auth.tabId}
        initialSession={auth.initialSession}
      />
    </SettingsProvider>
  );
}

function TabwhiskerShell({
  isFramed,
  initialOpacity,
  initialPending,
  tabId,
  initialSession,
}: {
  isFramed: boolean;
  initialOpacity: number;
  initialPending: Pending | null;
  tabId: number | null;
  initialSession: TabSessionState;
}): JSX.Element {
  const { settings, keys, loaded, setTheme } = useSettings();
  const [tab, setTab] = useState<TabId>(() =>
    initialSession.tab === 'settings' ? 'settings' : 'agent',
  );
  const [opacity, setOpacity] = useState(initialOpacity);
  const [guidanceCount, setGuidanceCount] = useState(0);
  const [pageGuard, setPageGuard] = useState<PageGuardDecision | null>(null);
  const [agentSeed, setAgentSeed] = useState<AgentSeed>({ prompt: '', nonce: 0 });
  const solveRef = useRef<SolveHandle | null>(null);
  const consumedInitialRef = useRef(false);
  const tabRefs = useRef<Record<TabId, HTMLButtonElement | null>>({
    agent: null,
    settings: null,
  });

  const selectTab = useCallback(
    (next: TabId) => {
      setTab(next);
      void patchTabSession(tabId, { tab: next });
    },
    [tabId],
  );

  const register = useCallback((handle: SolveHandle | null) => {
    solveRef.current = handle;
  }, []);

  // ------------------------------------------------- the host content script

  useEffect(() => {
    const onMessage = (event: MessageEvent): void => {
      if (event.source !== window.parent) return;
      const message: unknown = event.data;
      if (!isHostMessage(message)) return;
      if (message.type === 'geometry') setOpacity(clampOpacity(message.geometry.opacity));
    };
    window.addEventListener('message', onMessage);
    if (!isFramed) toHost({ channel: FRAME_CHANNEL, type: 'ready' });
    return () => window.removeEventListener('message', onMessage);
  }, [isFramed]);

  // ------------------------------------------------------- queued-up work

  const applyPending = useCallback(
    (pending: Pending | null) => {
      if (!pending) return;

      if (pending.quote) {
        const { text, pageTitle, pageUrl } = pending.quote;
        selectTab('agent');
        setAgentSeed((current) => ({
          nonce: current.nonce + 1,
          prompt: quoteSelection(text, pageTitle, pageUrl),
          autoSubmit: false,
        }));
      }
      for (const command of pending.commands) {
        if (
          command === 'capture' ||
          command === 'autofill' ||
          command === 'autofill-page'
        ) {
          selectTab('agent');
        }
        setTimeout(() => solveRef.current?.run(command), 0);
      }
    },
    [selectTab],
  );

  const drain = useCallback(async () => {
    const pending = (await chrome.runtime
      .sendMessage({ type: 'panel-ready' } satisfies RuntimeMessage)
      .catch(() => null)) as PanelReadyReply | null;
    if (!pending || pending.authorized === false) return;
    if (maybeReloadStaleWorker(pending.buildId)) return;
    applyPending(pending);
  }, [applyPending]);

  useEffect(() => {
    if (!consumedInitialRef.current) {
      consumedInitialRef.current = true;
      if (initialPending) {
        applyPending(initialPending);
      } else {
        void drain();
      }
    }
    const onRuntime = (message: RuntimeMessage): undefined => {
      if (message.type === 'ui-poke') void drain();
      else if (message.type === 'guidance-state') setGuidanceCount(message.count);
      return undefined;
    };
    chrome.runtime.onMessage.addListener(onRuntime);
    return () => chrome.runtime.onMessage.removeListener(onRuntime);
  }, [applyPending, drain, initialPending]);

  // mirror user-customized modifier shortcuts inside the iframe too so they work
  // regardless of whether focus is on the host page or inside the floating window.
  useEffect(() => {
    const actions: readonly TriggeredShortcutAction[] = [
      'autofill',
      'autofillPage',
      'circleSelect',
      'toggleWindow',
      'capture',
      'undoAutofill',
    ];
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!event.isTrusted) return;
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

  // ------------------------------------------------------------- page guard

  useEffect(() => {
    let alive = true;
    const refreshPageStatus = () => {
      chrome.runtime
        .sendMessage({ type: 'page-status' } satisfies RuntimeMessage)
        .then((reply: PageStatusReply | undefined) => {
          if (alive && reply?.ok) {
            setPageGuard(reply.decision);
          }
        })
        .catch(() => {});
    };
    refreshPageStatus();
    window.addEventListener('focus', refreshPageStatus);
    const onVis = () => {
      if (document.visibilityState === 'visible') refreshPageStatus();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      alive = false;
      window.removeEventListener('focus', refreshPageStatus);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [settings.blockedDomains, tab]);

  const clearGuidanceMarks = useCallback(() => {
    setGuidanceCount(0);
    chrome.runtime.sendMessage({ type: 'clear-guidance' } satisfies RuntimeMessage).catch(() => {});
  }, []);

  // ------------------------------------------------------------------ chrome

  const changeOpacity = useCallback((value: number) => {
    setOpacity(value);
    toHost({ channel: FRAME_CHANNEL, type: 'set-opacity', opacity: value });
  }, []);

  const onTabKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
      let nextIndex: number | null = null;
      if (event.key === 'ArrowRight') nextIndex = (index + 1) % TABS.length;
      else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + TABS.length) % TABS.length;
      else if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = TABS.length - 1;
      if (nextIndex === null) return;
      event.preventDefault();
      const nextTab = TABS[nextIndex]!.id;
      selectTab(nextTab);
      tabRefs.current[nextTab]?.focus();
    },
    [selectTab],
  );

  const lang = settings.uiLanguage;
  const isLight = settings.theme === 'light';
  const toggleTheme = useCallback(() => {
    setTheme(isLight ? 'dark' : 'light');
  }, [isLight, setTheme]);
  const needsKey = loaded && !hasKey(keys, settings.provider, settings.customBaseUrl);
  const blockedCategoryLabel = pageGuard
    ? t(lang, `blockedCat.${pageGuard.blockedCategory ?? 'prohibited'}` as I18nKey)
    : '';

  const activeTabIndex = Math.max(
    0,
    TABS.findIndex((entry) => entry.id === tab),
  );

  return (
    <div className="relative flex h-full flex-col overflow-x-hidden bg-surface text-foreground">
      <header
        data-titlebar
        className="flex h-10 shrink-0 cursor-grab items-center gap-2 border-b border-header-border bg-header px-3 select-none active:cursor-grabbing"
        onPointerDown={(event) => {
          if ((event.target as HTMLElement).closest('button, input, a')) return;
          startGesture(event, 'move');
        }}
      >
        <div className="flex min-w-0 flex-1 items-center justify-start gap-1.5">
          {pageGuard && !pageGuard.allowed ? (
            <span
              data-page-blocked={pageGuard.blockedCategory ?? 'prohibited'}
              title={pageGuard.reason ?? t(lang, 'header.protectedFallback')}
              className="inline-flex max-w-full items-center gap-1.5 truncate rounded-sm border border-border bg-elevated px-2 py-0.5 font-mono text-2xs font-medium leading-none text-muted"
            >
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-destructive" aria-hidden="true" />
              <span className="truncate">
                {t(lang, 'header.blocked')} ({blockedCategoryLabel})
              </span>
            </span>
          ) : null}

          {guidanceCount > 0 ? (
            <button
              type="button"
              data-clear-marks
              onClick={clearGuidanceMarks}
              title={t(lang, 'header.clearMarksTitle')}
              className="h-6 cursor-pointer rounded-sm border border-border bg-elevated px-2 font-mono text-2xs font-medium text-muted transition-colors duration-[120ms] hover:border-border-strong hover:bg-elevated-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
            >
              {t(lang, 'header.clearMarks', { count: guidanceCount })}
            </button>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <div
            role="tablist"
            aria-label={t(lang, 'header.sectionsAria')}
            className="relative grid grid-cols-2 rounded-md border border-border bg-canvas p-0.5"
          >
            <span
              aria-hidden="true"
              className="pointer-events-none absolute top-0.5 bottom-0.5 left-0.5 w-7 rounded-sm border border-border-strong bg-elevated transition-transform duration-[180ms] [transition-timing-function:cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
              style={{ transform: `translateX(${activeTabIndex * 100}%)` }}
            />
            {TABS.map((entry, index) => {
              const active = entry.id === tab;
              const label = t(lang, entry.labelKey);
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
                  aria-label={label}
                  title={label}
                  tabIndex={active ? 0 : -1}
                  data-tab={entry.id}
                  className={`relative z-10 flex h-7 w-7 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface ${
                    active ? 'text-foreground' : 'text-header-muted hover:text-header-ink'
                  }`}
                  onClick={() => selectTab(entry.id)}
                  onKeyDown={(event) => onTabKeyDown(event, index)}
                >
                  {entry.id === 'agent' ? <IconChat size={14} /> : <IconSettings size={14} />}
                  {entry.id === 'settings' && needsKey ? (
                    <>
                      <span
                        className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-accent"
                        aria-hidden="true"
                      />
                      <span className="sr-only">{t(lang, 'header.apiKeyRequiredSr')}</span>
                    </>
                  ) : null}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            data-theme-toggle
            onClick={toggleTheme}
            aria-pressed={isLight}
            aria-label={t(lang, isLight ? 'header.themeDark' : 'header.themeLight')}
            title={t(lang, isLight ? 'header.themeDark' : 'header.themeLight')}
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent text-header-muted transition-colors duration-[120ms] hover:bg-header-hover hover:text-header-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
          >
            {isLight ? <IconMoon size={14} /> : <IconSun size={14} />}
          </button>

          <button
            type="button"
            data-close
            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent text-header-muted transition-colors duration-[120ms] hover:bg-header-hover hover:text-header-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
            onClick={() => toHost({ channel: FRAME_CHANNEL, type: 'close' })}
            aria-label={t(lang, 'header.hideAria')}
            title={t(lang, 'header.hide', {
              shortcut: formatShortcutDisplay(settings.shortcuts.toggleWindow),
            })}
          >
            <IconClose size={14} />
          </button>
        </div>
      </header>

      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {!loaded ? (
          <div className="flex flex-1 flex-col gap-3 p-3" aria-busy="true">
            <div className="flex gap-2">
              <div className="tw-scanbar h-7 w-24 rounded-md" />
              <div className="tw-scanbar h-7 w-16 rounded-md" />
            </div>
            <div className="tw-scanbar h-8 w-full rounded-md" />
            <div className="mt-4 space-y-2">
              <div className="tw-scanbar h-3 w-3/4 rounded-sm" />
              <div className="tw-scanbar h-3 w-1/2 rounded-sm" />
            </div>
          </div>
        ) : (
          <>
            {pageGuard && !pageGuard.allowed && tab !== 'settings' ? (
              <div className="shrink-0 px-3 pt-2" data-site-blocked-banner>
                <Note tone="bad" className="py-1.5 text-2xs">
                  {pageGuard.reason ?? t(lang, 'header.protectedFallback')}
                </Note>
              </div>
            ) : null}

            {needsKey && tab !== 'settings' ? (
              <div className="shrink-0 px-3 pt-2">
                <Note tone="info" className="flex items-center justify-between gap-2 py-1.5 text-2xs">
                  <span>{t(lang, 'header.noKeyPrefix')}</span>
                  <Button
                    tone="accent"
                    size="sm"
                    data-action="add-key"
                    onClick={() => selectTab('settings')}
                  >
                    {t(lang, 'header.addKeyLink')}
                  </Button>
                </Note>
              </div>
            ) : null}

            {/* agent stays mounted so switching to settings never drops runs, screenshots, or messages. */}
            <div
              id="panel-agent"
              role="tabpanel"
              aria-labelledby="tab-agent"
              hidden={tab !== 'agent'}
              className={tab === 'agent' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}
            >
              <AgentTab
                active={tab === 'agent'}
                tabId={tabId}
                seed={agentSeed}
                initialState={initialSession.solve}
                register={register}
              />
            </div>
            {tab === 'settings' ? (
              <div
                id="panel-settings"
                role="tabpanel"
                aria-labelledby="tab-settings"
                className="flex min-h-0 flex-1 flex-col"
              >
                <Suspense fallback={<div className="flex-1 bg-surface" aria-busy="true" />}>
                  <SettingsTab opacity={opacity} onChangeOpacity={changeOpacity} />
                </Suspense>
              </div>
            ) : null}
          </>
        )}
      </main>

      <div
        data-resize
        className="absolute right-0 bottom-0 z-30 flex h-4 w-4 cursor-nwse-resize items-end justify-end p-0.5 text-subtle opacity-70 transition-opacity duration-150 hover:opacity-100"
        onPointerDown={(event) => startGesture(event, 'resize')}
        title={t(lang, 'header.resize')}
        aria-hidden="true"
      >
        <IconResizeCorner size={14} className="h-3 w-3" />
      </div>
    </div>
  );
}
