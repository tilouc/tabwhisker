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
import { Button, INPUT_CLASSES, Note } from '~/app/components/bits';
import {
  IconChat,
  IconClose,
  IconMoon,
  IconResizeCorner,
  IconSettings,
  IconSun,
} from '~/app/components/icons';
import { ChatTab, type ChatSeed, type SolveHandle } from '~/app/tabs/chat';
import { useMemory } from '~/app/state/memory';
import { preloadSettingsAndKeys, SettingsProvider, useSettings } from '~/app/state/settings';
import { BUILD_ID, isStaleWorkerBuild } from '~/shared/build-id';
import {
  CONSENT_KEY,
  grantConsent,
  hasValidConsent,
  loadConsent,
  PRIVACY_URL,
} from '~/shared/consent';
import { quoteSelection } from '~/llm/prompts';
import { providerReadiness } from '~/llm/models';
import { t, type I18nKey, type UiLanguage } from '~/shared/i18n';
import { countMemoryAnswers } from '~/shared/memory';
import { loadSettings, scaleByZoom } from '~/shared/settings';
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

type TabId = 'chat' | 'settings';

const TABS: { id: TabId; labelKey: I18nKey }[] = [
  { id: 'chat', labelKey: 'tab.chat' },
  { id: 'settings', labelKey: 'tab.settings' },
];

function toHost(message: FrameMessage): void {
  // parent page origin can be any http(s) site, so '*' is required upward;
  // messages contain only non-sensitive window geometry/gesture commands.
  window.parent.postMessage(message, '*');
}

let tabZoom = 1;
let tabZoomId: number | null = null;
let tabZoomInit = false;

function readTabZoom(id: number): void {
  try {
    if (typeof chrome?.tabs?.getZoom !== 'function') return;
    void chrome.tabs
      .getZoom(id)
      .then((zoom) => {
        tabZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
      })
      .catch(() => {});
  } catch {
    // keep current zoom if unavailable
  }
}

function initTabZoom(): void {
  if (tabZoomInit) return;
  tabZoomInit = true;
  try {
    if (
      typeof chrome?.tabs?.getCurrent !== 'function' ||
      typeof chrome?.tabs?.getZoom !== 'function'
    ) {
      return;
    }
    void chrome.tabs
      .getCurrent()
      .then((tab) => {
        if (typeof tab?.id !== 'number') return;
        tabZoomId = tab.id;
        readTabZoom(tab.id);
      })
      .catch(() => {});
    if (typeof chrome.tabs.onZoomChange?.addListener === 'function') {
      chrome.tabs.onZoomChange.addListener((info) => {
        if (tabZoomId === null || info.tabId !== tabZoomId) return;
        readTabZoom(info.tabId);
      });
    }
  } catch {
    // chrome.tabs unavailable (tests or standalone page)
  }
}

/**
 * runs a drag or a resize and reports the offset to the content script that
 * owns the window. screen coordinates match across the iframe boundary and are
 * scaled by the tab zoom factor.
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
      dx: scaleByZoom(move.screenX - originX, tabZoom),
      dy: scaleByZoom(move.screenY - originY, tabZoom),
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
  preloadSettingsAndKeys();
  initTabZoom();
  if (isFramedWindow()) {
    void authenticateFramedMount();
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

  const [auth, setAuth] = useState<FrameAuthResult | { status: 'pending' }>(() => ({
    status: 'pending',
  }));

  useEffect(() => {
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
  }, [isFramed]);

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
        initialPending={auth.initialPending}
        tabId={auth.tabId}
        initialSession={auth.initialSession}
      />
    </SettingsProvider>
  );
}

function MemoryWelcomeCard({
  lang,
  aiReady,
  showAddKey,
  onOpenMemory,
  onAddKey,
}: {
  lang: UiLanguage;
  aiReady: boolean;
  showAddKey: boolean;
  onOpenMemory: () => void;
  onAddKey: () => void;
}): JSX.Element {
  const mem = useMemory();
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [city, setCity] = useState('');
  const count = countMemoryAnswers(mem.memory);

  if (!mem.hydrated) return <></>;

  if (count > 0) {
    return (
      <div className="shrink-0 px-3 pt-2" data-memory-summary>
        <Note tone="good" className="tw-col flex flex-wrap items-center justify-between gap-2 py-1.5 text-2xs">
          <span>
            {t(lang, count === 1 ? 'memory.readySummaryOne' : 'memory.readySummary', { count })}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button tone="plain" size="sm" data-action="open-memory" onClick={onOpenMemory}>
              {t(lang, 'memory.editLink')}
            </Button>
            {!aiReady && showAddKey ? (
              <Button tone="quiet" size="sm" data-action="add-key" onClick={onAddKey}>
                {t(lang, 'memory.addKeyOptional')}
              </Button>
            ) : null}
          </div>
        </Note>
      </div>
    );
  }

  const canSave = [firstName, lastName, email, phone, city].some((v) => v.trim().length >= 2);

  return (
    <div className="shrink-0 px-3 pt-2" data-memory-welcome>
      <div className="tw-col flex flex-col gap-2 rounded-md border border-border bg-elevated p-2.5">
        <div className="flex flex-col gap-0.5">
          <div className="text-xs font-medium text-foreground">
            {t(lang, 'memory.firstTitle')}
          </div>
          <div className="text-2xs text-muted">
            {t(lang, 'memory.firstBody')}
          </div>
        </div>
        <form
          className="grid grid-cols-2 gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (!canSave) return;
            void mem.saveBasics({ firstName, lastName, email, phone, city });
          }}
        >
          <input
            type="text"
            data-basics-first-name
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
            placeholder={t(lang, 'memory.fieldFirstName')}
            className={`${INPUT_CLASSES} h-7 text-xs`}
          />
          <input
            type="text"
            data-basics-last-name
            value={lastName}
            onChange={(e) => setLastName(e.target.value)}
            placeholder={t(lang, 'memory.fieldLastName')}
            className={`${INPUT_CLASSES} h-7 text-xs`}
          />
          <input
            type="email"
            data-basics-email
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={t(lang, 'memory.fieldEmail')}
            className={`${INPUT_CLASSES} col-span-2 h-7 text-xs`}
          />
          <input
            type="tel"
            data-basics-phone
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder={t(lang, 'memory.fieldPhone')}
            className={`${INPUT_CLASSES} h-7 text-xs`}
          />
          <input
            type="text"
            data-basics-city
            value={city}
            onChange={(e) => setCity(e.target.value)}
            placeholder={t(lang, 'memory.fieldCity')}
            className={`${INPUT_CLASSES} h-7 text-xs`}
          />
          <div className="col-span-2 flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <Button
              tone="accent"
              size="sm"
              type="submit"
              data-action="save-basics"
              disabled={!canSave}
            >
              {t(lang, 'memory.saveBasics')}
            </Button>
            {!aiReady && showAddKey ? (
              <Button tone="quiet" size="sm" data-action="add-key" onClick={onAddKey}>
                {t(lang, 'memory.addKeyOptional')}
              </Button>
            ) : null}
          </div>
        </form>
      </div>
    </div>
  );
}

function ConsentCard({
  lang,
  onAgree,
  onNotNow,
}: {
  lang: UiLanguage;
  onAgree: () => void;
  onNotNow: () => void;
}): JSX.Element {
  return (
    <div
      data-consent-card
      className="flex flex-1 flex-col justify-center gap-4 overflow-y-auto overflow-x-hidden px-4 py-5"
    >
      <div className="tw-col flex flex-col gap-2.5 rounded-md border border-border bg-elevated p-4">
        <h1 className="tw-display m-0 text-md font-semibold text-foreground">
          {t(lang, 'consent.title')}
        </h1>
        <p className="m-0 text-xs leading-relaxed text-foreground">
          {t(lang, 'consent.p1')}
        </p>
        <p className="m-0 text-xs leading-relaxed text-foreground">
          {t(lang, 'consent.p2')}
        </p>
        <p className="m-0 text-xs leading-relaxed text-foreground">
          {t(lang, 'consent.p3')}
        </p>
        <p className="m-0 text-xs leading-relaxed text-foreground">
          {t(lang, 'consent.p4')}
        </p>
        <a
          href={PRIVACY_URL}
          target="_blank"
          rel="noreferrer"
          data-consent-privacy-link
          className="self-start text-xs text-accent underline-offset-2 transition-colors duration-150 hover:text-accent-hover hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-elevated"
        >
          {t(lang, 'consent.privacyLink')}
        </a>
        <div className="flex flex-wrap items-center gap-2 pt-2">
          <Button
            tone="accent"
            size="md"
            data-action="consent-agree"
            onClick={onAgree}
          >
            {t(lang, 'consent.agree')}
          </Button>
          <Button
            tone="quiet"
            size="md"
            data-action="consent-not-now"
            onClick={onNotNow}
          >
            {t(lang, 'consent.notNow')}
          </Button>
        </div>
      </div>
    </div>
  );
}

function TabwhiskerShell({
  isFramed,
  initialPending,
  tabId,
  initialSession,
}: {
  isFramed: boolean;
  initialPending: Pending | null;
  tabId: number | null;
  initialSession: TabSessionState;
}): JSX.Element {
  const {
    settings,
    keys,
    loaded,
    chromeAiStatus,
    chromeAiChecking,
    startChromeAiCheck,
    setTheme,
  } = useSettings();
  const [consentLoaded, setConsentLoaded] = useState(false);
  const [consented, setConsented] = useState(false);
  const [sessionState, setSessionState] = useState<TabSessionState>(() => initialSession);
  const [tab, setTab] = useState<TabId>(() =>
    initialSession.tab === 'settings' ? 'settings' : 'chat',
  );
  const [guidanceCount, setGuidanceCount] = useState(0);
  const [pageGuard, setPageGuard] = useState<PageGuardDecision | null>(null);
  const [chatSeed, setChatSeed] = useState<ChatSeed>({ prompt: '', nonce: 0 });
  const [modelThinking, setModelThinking] = useState(false);
  const solveRef = useRef<SolveHandle | null>(null);
  const consumedInitialRef = useRef(false);
  const tabRefs = useRef<Record<TabId, HTMLButtonElement | null>>({
    chat: null,
    settings: null,
  });

  useEffect(() => {
    let alive = true;
    void loadConsent().then((record) => {
      if (!alive) return;
      setConsented(record !== null);
      setConsentLoaded(true);
    });
    const onChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ): void => {
      if (!alive || areaName !== 'local' || !(CONSENT_KEY in changes)) return;
      const nextOk = hasValidConsent(changes[CONSENT_KEY]?.newValue);
      setConsentLoaded(true);
      setConsented(nextOk);
      if (!nextOk) {
        setTab('chat');
        setPageGuard(null);
        setGuidanceCount(0);
        setModelThinking(false);
        setSessionState(emptyTabSession());
      }
    };
    chrome.storage?.onChanged?.addListener?.(onChanged);
    return () => {
      alive = false;
      chrome.storage?.onChanged?.removeListener?.(onChanged);
    };
  }, []);

  const selectTab = useCallback(
    (next: TabId) => {
      setTab(next);
      if (consented) void patchTabSession(tabId, { tab: next });
    },
    [consented, tabId],
  );

  const register = useCallback((handle: SolveHandle | null) => {
    solveRef.current = handle;
  }, []);

  // ------------------------------------------------- the host content script

  useEffect(() => {
    if (!isFramed) toHost({ channel: FRAME_CHANNEL, type: 'ready' });
  }, [isFramed]);

  // ------------------------------------------------------- queued-up work

  const applyPending = useCallback(
    (pending: Pending | null) => {
      if (!pending) return;

      if (pending.quote) {
        const { text, pageTitle, pageUrl } = pending.quote;
        selectTab('chat');
        setChatSeed((current) => ({
          nonce: current.nonce + 1,
          prompt: quoteSelection(text, pageTitle, pageUrl),
          autoSubmit: false,
        }));
      }
      for (const command of pending.commands) {
        if (command === 'capture' || command === 'cat-action') {
          selectTab('chat');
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
    if (consented) applyPending(pending);
  }, [applyPending, consented]);

  useEffect(() => {
    if (!consentLoaded || !consented) return;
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
  }, [applyPending, consentLoaded, consented, drain, initialPending]);

  // mirror user-customized modifier shortcuts inside the iframe too so they work
  // regardless of whether focus is on the host page or inside the floating window.
  useEffect(() => {
    const actions: readonly TriggeredShortcutAction[] = [
      'catAction',
      'editSuggestion',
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
    if (!consentLoaded || !consented) return;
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
  }, [consentLoaded, consented, settings.blockedDomains, tab]);

  const handleAgreeConsent = useCallback(() => {
    void grantConsent().then(() => {
      setTab('chat');
      setConsented(true);
    });
  }, []);

  const handleNotNowConsent = useCallback(() => {
    if (isFramed) {
      toHost({ channel: FRAME_CHANNEL, type: 'close' });
    } else {
      chrome.runtime.sendMessage({ type: 'close-window' } satisfies RuntimeMessage).catch(() => {});
    }
  }, [isFramed]);

  const clearGuidanceMarks = useCallback(() => {
    setGuidanceCount(0);
    chrome.runtime.sendMessage({ type: 'clear-guidance' } satisfies RuntimeMessage).catch(() => {});
  }, []);

  // ------------------------------------------------------------------ chrome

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
  const readiness = loaded
    ? providerReadiness(keys, settings.provider, settings.customBaseUrl, chromeAiStatus)
    : null;
  const blockedCategoryLabel = pageGuard
    ? t(lang, `blockedCat.${pageGuard.blockedCategory ?? 'prohibited'}` as I18nKey)
    : '';

  const activeTabIndex = Math.max(
    0,
    TABS.findIndex((entry) => entry.id === tab),
  );

  return (
    <div className="relative flex h-full flex-col overflow-hidden bg-surface text-foreground">
      <header
        data-titlebar
        className="flex h-10 shrink-0 cursor-grab items-center gap-2 border-b border-header-border bg-header px-3 select-none active:cursor-grabbing"
        onPointerDown={(event) => {
          if ((event.target as HTMLElement).closest('button, input, a')) return;
          startGesture(event, 'move');
        }}
        onDoubleClick={(event) => {
          if ((event.target as HTMLElement).closest('button, input, a')) return;
          toHost({ channel: FRAME_CHANNEL, type: 'toggle-full-height' });
        }}
      >
        <div className="flex min-w-0 flex-1 items-center justify-start gap-1.5 overflow-hidden">
          <span
            data-brand-mark
            aria-hidden="true"
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] border border-border bg-white p-0.5"
          >
            <img
              src="icons/logo-mark.png"
              alt=""
              width={16}
              height={16}
              className={`h-4 w-4 object-contain${modelThinking ? ' tw-cat-peek' : ''}`}
            />
          </span>
          <span
            data-brand-name
            className="tw-display truncate text-sm font-semibold leading-none text-header-ink"
          >
            tabwhisker
          </span>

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
          {consented ? (
            <>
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
                      {entry.id === 'chat' ? <IconChat size={14} /> : <IconSettings size={14} />}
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
            </>
          ) : null}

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

      <main className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {!loaded || !consentLoaded ? (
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
        ) : !consented ? (
          <ConsentCard
            lang={lang}
            onAgree={handleAgreeConsent}
            onNotNow={handleNotNowConsent}
          />
        ) : (
          <>
            {pageGuard && !pageGuard.allowed && tab !== 'settings' ? (
              <div className="shrink-0 px-3 pt-2" data-site-blocked-banner>
                <Note tone="bad" className="tw-col py-1.5 text-2xs">
                  {pageGuard.reason ?? t(lang, 'header.protectedFallback')}
                </Note>
              </div>
            ) : null}

            {readiness?.notice === 'download-chrome-ai' && tab !== 'settings' ? (
              <div className="shrink-0 px-3 pt-2" data-chrome-ai-note="download">
                <Note tone="info" className="tw-col flex items-center justify-between gap-2 py-1.5 text-2xs">
                  <span>{t(lang, 'header.chromeAiDownload')}</span>
                  <Button
                    tone="accent"
                    size="sm"
                    data-action="download-chrome-ai"
                    disabled={chromeAiChecking}
                    onClick={() => {
                      void startChromeAiCheck();
                      selectTab('settings');
                    }}
                  >
                    {t(lang, 'header.chromeAiDownloadAction')}
                  </Button>
                </Note>
              </div>
            ) : null}

            <div
              id="panel-chat"
              role="tabpanel"
              aria-labelledby="tab-chat"
              hidden={tab !== 'chat'}
              className={tab === 'chat' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'}
            >
              <ChatTab
                active={tab === 'chat'}
                tabId={tabId}
                seed={chatSeed}
                initialState={sessionState.solve}
                onThinkingChange={setModelThinking}
                onOpenSettings={() => selectTab('settings')}
                register={register}
                headerCard={
                  <MemoryWelcomeCard
                    lang={lang}
                    aiReady={readiness?.status === 'ready'}
                    showAddKey={Boolean(readiness && readiness.status !== 'checking')}
                    onOpenMemory={() => selectTab('settings')}
                    onAddKey={() => selectTab('settings')}
                  />
                }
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
                  <SettingsTab />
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
