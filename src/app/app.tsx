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
import { preloadSettingsAndKeys, SettingsProvider, useSettings } from '~/app/state/settings';
import { ChatTab } from '~/app/tabs/chat';
import { MemoryTab } from '~/app/tabs/memory';
import { providerReadiness } from '~/llm/models';
import { BUILD_ID, isStaleWorkerBuild } from '~/shared/build-id';
import {
  CONSENT_KEY,
  grantConsent,
  hasValidConsent,
  loadConsent,
  PRIVACY_URL,
} from '~/shared/consent';
import { t, type I18nKey, type UiLanguage } from '~/shared/i18n';
import {
  FRAME_CHANNEL,
  isHostMessage,
  isValidMountNonce,
  type FrameMessage,
  type GestureMode,
  type PageStatusReply,
  type PanelReadyReply,
  type RuntimeMessage,
} from '~/shared/protocol';
import { loadSettings, scaleByZoom } from '~/shared/settings';
import { formatShortcutDisplay, matchesShortcut } from '~/shared/shortcuts';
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
  tabId,
  initialSession,
}: {
  isFramed: boolean;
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
  const [pageGuard, setPageGuard] = useState<PageGuardDecision | null>(null);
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

  useEffect(() => {
    if (!isFramed) toHost({ channel: FRAME_CHANNEL, type: 'ready' });
  }, [isFramed]);

  // mirror the toggle-window shortcut inside the iframe too.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!event.isTrusted) return;
      if (event.repeat) return;
      if (!event.ctrlKey && !event.altKey && !event.metaKey) return;
      if (document.querySelector('[data-shortcut][aria-pressed="true"]')) return;
      const binding = settings.shortcuts.toggleWindow;
      if (binding && matchesShortcut(event, binding)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        chrome.runtime
          .sendMessage({ type: 'shortcut-triggered', action: 'toggleWindow' } satisfies RuntimeMessage)
          .catch(() => {});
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
    const onFocus = () => refreshPageStatus();
    const onVis = () => {
      if (document.visibilityState === 'visible') refreshPageStatus();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      alive = false;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [consentLoaded, consented, settings.blockedDomains]);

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
              initialState={initialSession.chat}
              pageGuard={pageGuard}
              chromeAiNotice={readiness?.notice === 'download-chrome-ai'}
              onDownloadChromeAi={() => {
                void startChromeAiCheck();
                selectTab('settings');
              }}
              onOpenSettings={() => selectTab('settings')}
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
