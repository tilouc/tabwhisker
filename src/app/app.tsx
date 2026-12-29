// the window's shell: title bar (48px, drag/double-click), 3 text tabs
// (ask, memory, settings) with sliding underline, consent screen, and plumbing
// back to the content script that owns geometry and page guards.

import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { CatMark } from '~/app/components/cat-mark';
import { IconClose } from '~/app/components/icons';
import { ChatTab, type ChatSeed, type PageFieldCountState, type SolveHandle } from '~/app/tabs/chat';
import { MemoryTab } from '~/app/tabs/memory';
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
import { MEMORY_KEY } from '~/shared/memory';
import { loadSettings, scaleByZoom, SETTINGS_KEY } from '~/shared/settings';
import { formatShortcutDisplay, matchesShortcut } from '~/shared/shortcuts';
import {
  FRAME_CHANNEL,
  isHostMessage,
  isValidMountNonce,
  type FieldCountReply,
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
  type PanelTabId,
  type TabSessionState,
} from '~/shared/tab-session';

const SettingsTab = lazy(() =>
  import('~/app/tabs/settings').then((mod) => ({ default: mod.SettingsTab })),
);

const TABS: { id: PanelTabId; labelKey: I18nKey }[] = [
  { id: 'chat', labelKey: 'tab.ask' },
  { id: 'memory', labelKey: 'tab.memory' },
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

let activeGestureCleanup: (() => void) | null = null;

/**
 * runs a drag or a resize and reports the offset to the content script that
 * owns the window. screen coordinates match across the iframe boundary and are
 * scaled by the tab zoom factor; clientX/clientY let the host continue tracking
 * on its sheet if the pointer leaves the iframe before capture engages.
 */
function startGesture(event: ReactPointerEvent<HTMLElement>, mode: GestureMode): void {
  if (event.button !== 0) return;
  activeGestureCleanup?.();
  const handle = event.currentTarget;
  const originX = event.screenX;
  const originY = event.screenY;

  try {
    handle.setPointerCapture(event.pointerId);
  } catch {
    // ignore if capture is rejected; the host sheet tracks the drag too.
  }
  toHost({
    channel: FRAME_CHANNEL,
    type: 'gesture-start',
    mode,
    x: event.clientX,
    y: event.clientY,
  });

  const cleanup = (): void => {
    handle.removeEventListener('pointermove', onMove);
    handle.removeEventListener('pointerup', onDone);
    handle.removeEventListener('pointercancel', onDone);
    if (activeGestureCleanup === cleanup) activeGestureCleanup = null;
  };

  const onDone = (end: PointerEvent): void => {
    if (end.pointerId !== event.pointerId) return;
    cleanup();
    toHost({ channel: FRAME_CHANNEL, type: 'gesture-end' });
  };

  const onMove = (move: PointerEvent): void => {
    if (move.pointerId !== event.pointerId) return;
    if (move.buttons === 0) {
      onDone(move);
      return;
    }
    toHost({
      channel: FRAME_CHANNEL,
      type: 'gesture-move',
      dx: scaleByZoom(move.screenX - originX, tabZoom),
      dy: scaleByZoom(move.screenY - originY, tabZoom),
    });
  };

  activeGestureCleanup = cleanup;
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
      if (!isHostMessage(message) || message.type !== 'geometry') return;
      if (!isValidMountNonce(message.mountNonce)) return;
      if (triedNonces.has(message.mountNonce)) {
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
    <section className="win" data-unauthorized-frame>
      <div className="body">
        <div className="col here">
          <h2>{t(lang, 'header.blockedTitle')}</h2>
          <p className="soft">{t(lang, 'header.blockedBody')}</p>
        </div>
      </div>
    </section>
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
    return <section className="win" aria-busy="true" />;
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

function ConsentCard({
  lang,
  accent,
  onAgree,
  onNotNow,
}: {
  lang: UiLanguage;
  accent: string;
  onAgree: () => void;
  onNotNow: () => void;
}): JSX.Element {
  return (
    <>
      <div className="body" data-consent-card>
        <div className="col hello">
          <h2>{t(lang, 'consent.title')}</h2>
          <p>{t(lang, 'consent.p1')}</p>
          <p>{t(lang, 'consent.p2')}</p>
          <p>{t(lang, 'consent.p3')}</p>
          <p>{t(lang, 'consent.p4')}</p>
          <p>
            <a
              href={PRIVACY_URL}
              target="_blank"
              rel="noreferrer"
              data-consent-privacy-link
            >
              {t(lang, 'consent.privacyLink')}
            </a>
          </p>
        </div>
      </div>
      <footer className="ledge ask-first">
        <div className="in">
          <CatMark accent={accent} />
          <button
            type="button"
            className="key main big"
            data-action="consent-agree"
            onClick={onAgree}
          >
            {t(lang, 'consent.agree')}
          </button>
          <button
            type="button"
            className="say"
            data-action="consent-not-now"
            onClick={onNotNow}
          >
            {t(lang, 'consent.notNow')}
          </button>
        </div>
      </footer>
    </>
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
    startChromeAiCheck,
  } = useSettings();
  const [consentLoaded, setConsentLoaded] = useState(false);
  const [consented, setConsented] = useState(false);
  const [tab, setTab] = useState<PanelTabId>(() => initialSession.tab);
  const [guidanceCount, setGuidanceCount] = useState(0);
  const [pageGuard, setPageGuard] = useState<PageGuardDecision | null>(null);
  const [fieldCount, setFieldCount] = useState<PageFieldCountState>({
    status: 'loading',
    known: 0,
    total: 0,
  });
  const [justFilledAll, setJustFilledAll] = useState(false);
  const [chatSeed, setChatSeed] = useState<ChatSeed>({ prompt: '', nonce: 0 });
  const solveRef = useRef<SolveHandle | null>(null);
  const consumedInitialRef = useRef(false);
  const countSeqRef = useRef(0);
  const tabRefs = useRef<Record<PanelTabId, HTMLButtonElement | null>>({
    chat: null,
    memory: null,
    settings: null,
  });
  const tablistRef = useRef<HTMLDivElement>(null);
  const [inkStyle, setInkStyle] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });
  const inkMeasuredRef = useRef(false);

  const measureTabInk = useCallback(() => {
    const activeEl = tabRefs.current[tab];
    if (!activeEl) return;
    const pad = 10;
    const left = activeEl.offsetLeft + pad;
    const width = Math.max(12, activeEl.offsetWidth - pad * 2);
    setInkStyle({ left, width, ready: inkMeasuredRef.current });
    inkMeasuredRef.current = true;
  }, [tab]);

  useLayoutEffect(() => {
    if (!consented) return;
    measureTabInk();
  }, [consented, tab, settings.uiLanguage, measureTabInk]);

  useEffect(() => {
    if (!consented) return;
    const onResize = (): void => measureTabInk();
    window.addEventListener('resize', onResize);
    const fontsReady = document.fonts?.ready;
    if (fontsReady) {
      void fontsReady.then(() => measureTabInk());
    }
    return () => window.removeEventListener('resize', onResize);
  }, [consented, measureTabInk]);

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
        setFieldCount({ status: 'loading', known: 0, total: 0 });
        setJustFilledAll(false);
      }
    };
    chrome.storage?.onChanged?.addListener?.(onChanged);
    return () => {
      alive = false;
      chrome.storage?.onChanged?.removeListener?.(onChanged);
    };
  }, []);

  const selectTab = useCallback(
    (next: PanelTabId) => {
      setTab(next);
      if (consented) void patchTabSession(tabId, { tab: next });
    },
    [consented, tabId],
  );

  const register = useCallback((handle: SolveHandle | null) => {
    solveRef.current = handle;
  }, []);

  useEffect(() => {
    if (!isFramed) toHost({ channel: FRAME_CHANNEL, type: 'ready' });
  }, [isFramed]);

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

  // page guard + shared local field count
  const refreshFieldCount = useCallback(() => {
    if (!consentLoaded || !consented) return;
    const seq = (countSeqRef.current += 1);
    chrome.runtime
      .sendMessage({ type: 'count-page-fields' } satisfies RuntimeMessage)
      .then((reply: FieldCountReply | undefined) => {
        if (seq !== countSeqRef.current) return;
        if (reply && reply.ok) {
          if (reply.status !== 'ok' || reply.known > 0) {
            setJustFilledAll(false);
          }
          setFieldCount({
            status: reply.status,
            known: reply.known,
            total: reply.total,
            ...(reply.blockedReason ? { blockedReason: reply.blockedReason } : {}),
            ...(reply.hasLargeIframe ? { hasLargeIframe: true } : {}),
          });
        } else {
          setFieldCount({ status: 'unavailable', known: 0, total: 0 });
        }
      })
      .catch(() => {
        if (seq !== countSeqRef.current) return;
        setFieldCount({ status: 'unavailable', known: 0, total: 0 });
      });
  }, [consentLoaded, consented]);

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
      else if (
        message.type === 'autofill-applied' &&
        message.result?.appliedCount > 0 &&
        !message.remainingPlan
      ) {
        setJustFilledAll(true);
        refreshFieldCount();
      }
      return undefined;
    };
    chrome.runtime.onMessage.addListener(onRuntime);
    return () => chrome.runtime.onMessage.removeListener(onRuntime);
  }, [applyPending, consentLoaded, consented, drain, initialPending, refreshFieldCount]);

  // mirror user-customized modifier shortcuts inside the iframe too.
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
    if (tab === 'chat') refreshFieldCount();
    const onFocus = () => {
      refreshPageStatus();
      if (tab === 'chat') refreshFieldCount();
    };
    const onVis = () => {
      if (document.visibilityState === 'visible') onFocus();
    };
    const onHostMessage = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      if (isHostMessage(event.data) && event.data.type === 'fields-dirty' && tab === 'chat') {
        refreshFieldCount();
      }
    };
    const onStorage = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      if (areaName !== 'local') return;
      if (MEMORY_KEY in changes || SETTINGS_KEY in changes) {
        if (tab === 'chat') refreshFieldCount();
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('message', onHostMessage);
    chrome.storage?.onChanged?.addListener?.(onStorage);
    return () => {
      alive = false;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('message', onHostMessage);
      chrome.storage?.onChanged?.removeListener?.(onStorage);
    };
  }, [consentLoaded, consented, settings.blockedDomains, settings.autofillMode, tab, refreshFieldCount]);

  const handleTriggerCatAction = useCallback(() => {
    chrome.runtime
      .sendMessage({ type: 'shortcut-triggered', action: 'catAction' } satisfies RuntimeMessage)
      .catch(() => {});
  }, []);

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
  const readiness = loaded
    ? providerReadiness(keys, settings.provider, settings.customBaseUrl, chromeAiStatus)
    : null;

  return (
    <section className="win" aria-label="tabwhisker">
      <header
        className="bar"
        data-titlebar
        onPointerDown={(event) => {
          if ((event.target as HTMLElement).closest('button, input, a')) return;
          startGesture(event, 'move');
        }}
        onDoubleClick={(event) => {
          if ((event.target as HTMLElement).closest('button, input, a')) return;
          toHost({ channel: FRAME_CHANNEL, type: 'toggle-full-height' });
        }}
      >
        <span className="mark" data-brand-name>
          tabwhisker
        </span>

        {consented ? (
          <div
            ref={tablistRef}
            className="tablist"
            role="tablist"
            aria-label={t(lang, 'header.sectionsAria')}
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
                  className="tab"
                  aria-selected={active}
                  aria-controls={`panel-${entry.id}`}
                  tabIndex={active ? 0 : -1}
                  data-tab={entry.id}
                  onClick={() => selectTab(entry.id)}
                  onKeyDown={(event) => onTabKeyDown(event, index)}
                >
                  {t(lang, entry.labelKey)}
                </button>
              );
            })}
            <span
              aria-hidden="true"
              className={`tab-ink${inkStyle.ready ? '' : ' no-anim'}`}
              style={{
                width: `${inkStyle.width}px`,
                transform: `translateX(${inkStyle.left}px)`,
              }}
            />
          </div>
        ) : null}

        <span className="gap" />

        {consented && guidanceCount > 0 ? (
          <button
            type="button"
            className="say"
            data-clear-marks
            onClick={clearGuidanceMarks}
            title={t(lang, 'header.clearMarksTitle')}
            style={{ fontSize: '12.5px', padding: '4px 6px' }}
          >
            {t(lang, 'header.clearMarks', { count: guidanceCount })}
          </button>
        ) : null}

        <button
          type="button"
          className="ico"
          data-close
          onClick={() => toHost({ channel: FRAME_CHANNEL, type: 'close' })}
          aria-label={t(lang, 'header.hideAria')}
          title={t(lang, 'header.hide', {
            shortcut: formatShortcutDisplay(settings.shortcuts.toggleWindow),
          })}
        >
          <IconClose size={17} />
        </button>
      </header>

      {!loaded || !consentLoaded ? (
        <div className="body" aria-busy="true" />
      ) : !consented ? (
        <ConsentCard
          lang={lang}
          accent={settings.accent}
          onAgree={handleAgreeConsent}
          onNotNow={handleNotNowConsent}
        />
      ) : (
        <>
          <div
            id="panel-chat"
            role="tabpanel"
            aria-labelledby="tab-chat"
            hidden={tab !== 'chat'}
            style={
              tab === 'chat'
                ? { display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }
                : { display: 'none' }
            }
          >
            <ChatTab
              active={tab === 'chat'}
              tabId={tabId}
              seed={chatSeed}
              initialState={initialSession.solve}
              fieldCount={fieldCount}
              justFilledAll={justFilledAll}
              pageGuard={pageGuard}
              chromeAiNotice={readiness?.notice === 'download-chrome-ai'}
              onTriggerCatAction={handleTriggerCatAction}
              onDownloadChromeAi={() => {
                void startChromeAiCheck();
                selectTab('settings');
              }}
              onOpenMemory={() => selectTab('memory')}
              onOpenSettings={() => selectTab('settings')}
              register={register}
            />
          </div>

          {tab === 'memory' ? (
            <div
              id="panel-memory"
              role="tabpanel"
              aria-labelledby="tab-memory"
              style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
            >
              <MemoryTab lang={lang} />
            </div>
          ) : null}

          {tab === 'settings' ? (
            <div
              id="panel-settings"
              role="tabpanel"
              aria-labelledby="tab-settings"
              style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}
            >
              <Suspense fallback={<div className="body" aria-busy="true" />}>
                <SettingsTab />
              </Suspense>
            </div>
          ) : null}
        </>
      )}

      <div
        data-resize
        className="resize-corner"
        onPointerDown={(event) => startGesture(event, 'resize')}
        aria-hidden="true"
      />
    </section>
  );
}
