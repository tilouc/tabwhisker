// settings and keys, loaded once and shared with the whole ui.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { flushSync } from 'react-dom';
import {
  checkChromeAiAvailability,
  CHROME_AI_UNAVAILABLE_MESSAGE,
  verifyChromeAi,
  type ChromeAiStatus,
} from '~/llm/chrome-ai';
import { themePalette } from '~/shared/accent';
import { CONSENT_KEY, hasValidConsent, isConsented } from '~/shared/consent';
import {
  coerceKeys,
  coerceSettings,
  DEFAULT_KEYS,
  DEFAULT_SETTINGS,
  KEYS_KEY,
  loadKeys,
  loadSettings,
  peekCachedKeys,
  peekCachedSettings,
  saveKeys,
  saveSettings,
  SETTINGS_KEY,
  type Keys,
  type Settings,
  type ThemeMode,
} from '~/shared/settings';

/** starts loading settings & keys in parallel with the iframe auth handshake. */
export function preloadSettingsAndKeys(): void {
  void loadSettings()
    .then((loaded) => {
      applyAppearance(loaded.theme, loaded.accent);
    })
    .catch(() => {});
  void loadKeys().catch(() => {});
}

interface SettingsStore {
  settings: Settings;
  keys: Keys;
  loaded: boolean;
  chromeAiStatus: ChromeAiStatus | null;
  chromeAiChecking: boolean;
  chromeAiProgress: number | null;
  startChromeAiCheck(): Promise<{ status: ChromeAiStatus; error?: string }>;
  update(patch: Partial<Settings>): void;
  setTheme(theme: ThemeMode): void;
  setKey(provider: keyof Keys, value: string): void;
}

const Context = createContext<SettingsStore | null>(null);

/** paints the complete accent-matched dark or light palette onto documentElement. */
function applyPaletteCss(theme: ThemeMode, accent: string): void {
  const palette = themePalette(accent, theme);
  const root = document.documentElement.style;
  root.setProperty('--tw-canvas', palette.canvas);
  root.setProperty('--tw-surface', palette.surface);
  root.setProperty('--tw-elevated', palette.elevated);
  root.setProperty('--tw-elevated-hover', palette.elevatedHover);
  root.setProperty('--tw-border', palette.border);
  root.setProperty('--tw-border-strong', palette.borderStrong);
  root.setProperty('--tw-header', palette.header);
  root.setProperty('--tw-header-subtle', palette.headerSubtle);
  root.setProperty('--tw-header-border', palette.headerBorder);
  root.setProperty('--tw-header-ink', palette.headerInk);
  root.setProperty('--tw-header-muted', palette.headerMuted);
  root.setProperty('--tw-header-hover', palette.headerHover);
  root.setProperty('--tw-foreground', palette.foreground);
  root.setProperty('--tw-muted', palette.muted);
  root.setProperty('--tw-subtle', palette.subtle);
  root.setProperty('--tw-accent', palette.accent);
  root.setProperty('--tw-accent-hover', palette.accentHover);
  root.setProperty('--tw-accent-soft', palette.accentSoft);
  root.setProperty('--tw-accent-ink', palette.accentInk);
  root.setProperty('--tw-popover-shadow', palette.popoverShadow);
}

let themeSwapSeq = 0;
let lastAppliedSig = '';

/** sets light/dark mode and accent-matched palette atomically, using View Transitions when requested. */
function applyAppearance(
  theme: ThemeMode,
  accent: string,
  options?: { animate?: boolean; syncReact?: () => void },
): void {
  const root = document.documentElement;
  const sig = `${theme}|${accent}`;
  const alreadyMatches =
    lastAppliedSig === sig &&
    root.dataset.theme === theme &&
    root.classList.contains('dark') === (theme === 'dark');
  if (alreadyMatches) {
    options?.syncReact?.();
    return;
  }

  const seq = ++themeSwapSeq;
  root.classList.add('tw-theme-switching');

  let cleaned = false;
  const fallbackTimer = window.setTimeout(() => {
    cleanup();
  }, 400);

  const cleanup = (): void => {
    if (cleaned) return;
    cleaned = true;
    window.clearTimeout(fallbackTimer);
    if (seq === themeSwapSeq) {
      root.classList.remove('tw-theme-switching');
    }
  };

  const applyDom = (): void => {
    lastAppliedSig = sig;
    applyPaletteCss(theme, accent);
    root.dataset.theme = theme;
    root.classList.toggle('dark', theme === 'dark');
    options?.syncReact?.();
    void root.offsetHeight;
  };

  const wantsAnimation =
    options?.animate === true &&
    !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { finished: Promise<void> };
  };

  if (wantsAnimation && typeof doc.startViewTransition === 'function') {
    try {
      const vt = doc.startViewTransition(() => {
        applyDom();
      });
      vt.finished.then(cleanup, cleanup);
      return;
    } catch {
      // fall through to synchronous swap + rAF cleanup
    }
  }

  applyDom();
  requestAnimationFrame(() => {
    requestAnimationFrame(cleanup);
  });
}

export function SettingsProvider({ children }: { children: ReactNode }): JSX.Element {
  const initialSettings = peekCachedSettings();
  const initialKeys = peekCachedKeys();
  const [settings, setSettings] = useState<Settings>(() => initialSettings ?? DEFAULT_SETTINGS);
  const [keys, setKeys] = useState<Keys>(() => initialKeys ?? DEFAULT_KEYS);
  const [loaded, setLoaded] = useState(() => Boolean(initialSettings && initialKeys));
  const [chromeAiStatus, setChromeAiStatus] = useState<ChromeAiStatus | null>(null);
  const [chromeAiChecking, setChromeAiChecking] = useState(false);
  const [chromeAiProgress, setChromeAiProgress] = useState<number | null>(null);
  const chromeAiAbortRef = useRef<AbortController | null>(null);
  const liveRef = useRef(true);

  useEffect(() => {
    liveRef.current = true;
    return () => {
      liveRef.current = false;
      chromeAiAbortRef.current?.abort();
      chromeAiAbortRef.current = null;
    };
  }, []);

  const refreshChromeAiStatus = useCallback(async () => {
    if (!(await isConsented())) return;
    try {
      const next = await checkChromeAiAvailability();
      if (liveRef.current) setChromeAiStatus(next);
    } catch {
      if (liveRef.current) setChromeAiStatus('unavailable');
    }
  }, []);

  useEffect(() => {
    void refreshChromeAiStatus();
  }, [refreshChromeAiStatus]);

  useEffect(() => {
    if (settings.provider !== 'chrome-ai' || chromeAiStatus === 'available') return;
    const onFocus = (): void => {
      if (!chromeAiAbortRef.current) void refreshChromeAiStatus();
    };
    const onVis = (): void => {
      if (document.visibilityState === 'visible' && !chromeAiAbortRef.current) {
        void refreshChromeAiStatus();
      }
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [chromeAiStatus, refreshChromeAiStatus, settings.provider]);

  const startChromeAiCheck = useCallback(async (): Promise<{
    status: ChromeAiStatus;
    error?: string;
  }> => {
    chromeAiAbortRef.current?.abort();
    const controller = new AbortController();
    chromeAiAbortRef.current = controller;
    if (liveRef.current) {
      setChromeAiChecking(true);
      setChromeAiProgress(null);
    }
    try {
      const status = await verifyChromeAi(controller.signal, (progress) => {
        if (!controller.signal.aborted && liveRef.current) {
          setChromeAiProgress(progress.percent);
        }
      });
      if (!controller.signal.aborted && liveRef.current) {
        setChromeAiStatus(status);
      }
      return { status };
    } catch (error) {
      const message =
        error instanceof Error && error.message.trim()
          ? error.message.trim()
          : CHROME_AI_UNAVAILABLE_MESSAGE;
      const latest = await checkChromeAiAvailability().catch(() => 'unavailable' as const);
      if (!controller.signal.aborted && liveRef.current) {
        setChromeAiStatus(latest);
      }
      return { status: latest, error: message };
    } finally {
      if (!controller.signal.aborted && liveRef.current) {
        setChromeAiChecking(false);
        setChromeAiProgress(null);
        if (chromeAiAbortRef.current === controller) chromeAiAbortRef.current = null;
      }
    }
  }, []);

  // serialize rapid local settings writes (latest-wins coalescing) and track
  // self-echoed payloads so trailing chrome.storage.onChanged events never
  // clobber controlled text inputs mid-typing.
  const queuedSettingsRef = useRef<Settings | null>(null);
  const settingsWritingRef = useRef(false);
  const recentSettingsWritesRef = useRef<string[]>([]);
  const recentKeysWritesRef = useRef<string[]>([]);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const flushSettingsQueue = useCallback(() => {
    if (settingsWritingRef.current) return;
    const next = queuedSettingsRef.current;
    if (!next) return;
    queuedSettingsRef.current = null;
    settingsWritingRef.current = true;
    const coerced = coerceSettings(next);
    const sig = JSON.stringify(coerced);
    recentSettingsWritesRef.current.push(sig);
    if (recentSettingsWritesRef.current.length > 8) {
      recentSettingsWritesRef.current.shift();
    }
    void saveSettings(coerced).finally(() => {
      settingsWritingRef.current = false;
      if (queuedSettingsRef.current) flushSettingsQueue();
    });
  }, []);

  useEffect(() => {
    let live = true;
    void (async () => {
      const [storedSettings, storedKeys] = await Promise.all([loadSettings(), loadKeys()]);
      if (!live) return;
      setSettings(storedSettings);
      setKeys(storedKeys);
      setLoaded(true);
    })();
    const onChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ): void => {
      if (!live || areaName !== 'local') return;
      if (CONSENT_KEY in changes && hasValidConsent(changes[CONSENT_KEY]?.newValue)) {
        void refreshChromeAiStatus();
      }
      if (SETTINGS_KEY in changes) {
        if (changes[SETTINGS_KEY]?.newValue === undefined) {
          queuedSettingsRef.current = null;
          recentSettingsWritesRef.current = [];
          setSettings(DEFAULT_SETTINGS);
        } else {
          const coerced = coerceSettings(changes[SETTINGS_KEY].newValue);
          const sig = JSON.stringify(coerced);
          const selfIdx = recentSettingsWritesRef.current.indexOf(sig);
          if (selfIdx !== -1) {
            recentSettingsWritesRef.current.splice(0, selfIdx + 1);
          } else if (!settingsWritingRef.current && !queuedSettingsRef.current) {
            setSettings(coerced);
          }
        }
      }
      if (KEYS_KEY in changes) {
        if (changes[KEYS_KEY]?.newValue === undefined) {
          recentKeysWritesRef.current = [];
          setKeys(DEFAULT_KEYS);
        } else {
          const coerced = coerceKeys(changes[KEYS_KEY].newValue);
          const sig = JSON.stringify(coerced);
          const selfIdx = recentKeysWritesRef.current.indexOf(sig);
          if (selfIdx !== -1) {
            recentKeysWritesRef.current.splice(0, selfIdx + 1);
          } else {
            setKeys(coerced);
          }
        }
      }
    };
    chrome.storage.onChanged?.addListener(onChanged);

    return () => {
      live = false;
      chrome.storage.onChanged?.removeListener(onChanged);
    };
  }, [refreshChromeAiStatus]);

  useEffect(() => {
    applyAppearance(settings.theme, settings.accent);
  }, [settings.accent, settings.theme]);

  useEffect(() => {
    document.documentElement.lang = settings.uiLanguage;
  }, [settings.uiLanguage]);

  const update = useCallback(
    (patch: Partial<Settings>) => {
      setSettings((current) => {
        const next = { ...current, ...patch };
        queuedSettingsRef.current = next;
        flushSettingsQueue();
        return next;
      });
    },
    [flushSettingsQueue],
  );

  const setTheme = useCallback(
    (theme: ThemeMode) => {
      applyAppearance(theme, settingsRef.current.accent, {
        animate: true,
        syncReact: () => {
          flushSync(() => {
            update({ theme });
          });
        },
      });
    },
    [update],
  );

  const setKey = useCallback((provider: keyof Keys, value: string) => {
    setKeys((current) => {
      const next = { ...current, [provider]: value };
      const coerced = coerceKeys(next);
      recentKeysWritesRef.current.push(JSON.stringify(coerced));
      if (recentKeysWritesRef.current.length > 8) recentKeysWritesRef.current.shift();
      void saveKeys(coerced);
      return next;
    });
  }, []);

  const value = useMemo<SettingsStore>(
    () => ({
      settings,
      keys,
      loaded,
      chromeAiStatus,
      chromeAiChecking,
      chromeAiProgress,
      startChromeAiCheck,
      update,
      setTheme,
      setKey,
    }),
    [
      settings,
      keys,
      loaded,
      chromeAiStatus,
      chromeAiChecking,
      chromeAiProgress,
      startChromeAiCheck,
      update,
      setTheme,
      setKey,
    ],
  );

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useSettings(): SettingsStore {
  const store = useContext(Context);
  if (!store) throw new Error('useSettings used outside the provider');
  return store;
}
