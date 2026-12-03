// settings and keys, loaded once and shared with the whole ui.

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { accentTokens } from '~/shared/accent';
import {
  DEFAULT_KEYS,
  DEFAULT_SETTINGS,
  loadKeys,
  loadSettings,
  saveKeys,
  saveSettings,
  type Keys,
  type Settings,
} from '~/shared/settings';

interface SettingsStore {
  settings: Settings;
  keys: Keys;
  loaded: boolean;
  update(patch: Partial<Settings>): void;
  setKey(provider: keyof Keys, value: string): void;
}

const Context = createContext<SettingsStore | null>(null);

/** paints the chosen accent onto the document, so every surface can use it. */
function applyAccent(accent: string): void {
  const tokens = accentTokens(accent);
  const root = document.documentElement.style;
  root.setProperty('--tw-accent', tokens.accent);
  root.setProperty('--tw-accent-hover', tokens.accentHover);
  root.setProperty('--tw-accent-soft', tokens.accentSoft);
  root.setProperty('--tw-accent-ink', tokens.accentInk);
}

export function SettingsProvider({ children }: { children: ReactNode }): JSX.Element {
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [keys, setKeys] = useState<Keys>(DEFAULT_KEYS);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let live = true;
    void (async () => {
      const [storedSettings, storedKeys] = await Promise.all([loadSettings(), loadKeys()]);
      if (!live) return;
      setSettings(storedSettings);
      setKeys(storedKeys);
      setLoaded(true);
    })();
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    applyAccent(settings.accent);
  }, [settings.accent]);

  const update = useCallback((patch: Partial<Settings>) => {
    setSettings((current) => {
      const next = { ...current, ...patch };
      void saveSettings(next);
      return next;
    });
  }, []);

  const setKey = useCallback((provider: keyof Keys, value: string) => {
    setKeys((current) => {
      const next = { ...current, [provider]: value };
      void saveKeys(next);
      return next;
    });
  }, []);

  const value = useMemo<SettingsStore>(
    () => ({ settings, keys, loaded, update, setKey }),
    [settings, keys, loaded, update, setKey],
  );

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useSettings(): SettingsStore {
  const store = useContext(Context);
  if (!store) throw new Error('useSettings used outside the provider');
  return store;
}
