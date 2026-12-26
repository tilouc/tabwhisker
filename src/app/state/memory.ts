// React hook backed by chrome.storage.local (`memory`) so panel and settings
// always share the exact same live local memory store.

import { useCallback, useEffect, useState } from 'react';
import {
  allowSiteForRemember,
  clearMemory,
  coerceMemoryStore,
  deleteMemoryAnswer,
  deleteMemoryEntry,
  emptyMemoryStore,
  loadMemory,
  MEMORY_KEY,
  runOneTimeLegacyUpgrade,
  saveMemory,
  upsertMemoryAnswer,
  type MemoryStore,
  type PersonScope,
} from '~/shared/memory';

export interface MemoryController {
  memory: MemoryStore;
  hydrated: boolean;
  saveBasics(basics: {
    firstName?: string;
    lastName?: string;
    email?: string;
    phone?: string;
    city?: string;
  }): Promise<void>;
  upsert(input: {
    label: string;
    value: string;
    personScope?: PersonScope;
    mode?: 'add' | 'replace';
    replaceAnswerId?: string;
    sourceDomain?: string;
  }): Promise<void>;
  removeAnswer(questionKey: string, answerId: string): Promise<void>;
  removeEntry(questionKey: string): Promise<void>;
  eraseAll(): Promise<void>;
  allowSite(domain: string): Promise<void>;
}

export function useMemory(): MemoryController {
  const [memory, setMemory] = useState<MemoryStore>(() => emptyMemoryStore());
  const [hydrated, setHydrated] = useState(false);

  useEffect(() => {
    let alive = true;
    void runOneTimeLegacyUpgrade()
      .then(() => loadMemory())
      .then((store) => {
        if (!alive) return;
        setMemory(store);
        setHydrated(true);
      })
      .catch(() => {
        if (alive) setHydrated(true);
      });

    const onChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      if (areaName !== 'local' || !(MEMORY_KEY in changes)) return;
      setMemory(coerceMemoryStore(changes[MEMORY_KEY]?.newValue));
    };
    chrome.storage?.onChanged?.addListener?.(onChanged);
    return () => {
      alive = false;
      chrome.storage?.onChanged?.removeListener?.(onChanged);
    };
  }, []);

  const persist = useCallback(async (next: MemoryStore) => {
    setMemory(next);
    const saved = await saveMemory(next);
    setMemory(saved);
  }, []);

  const saveBasics = useCallback(
    async (basics: {
      firstName?: string;
      lastName?: string;
      email?: string;
      phone?: string;
      city?: string;
    }) => {
      const latest = await loadMemory();
      let next = latest;
      const now = Date.now();
      const pairs: [string, string | undefined][] = [
        ['first name', basics.firstName],
        ['last name', basics.lastName],
        ['email', basics.email],
        ['phone', basics.phone],
        ['city', basics.city],
      ];
      for (const [label, raw] of pairs) {
        const val = (raw ?? '').trim();
        if (val.length < 2) continue;
        next = upsertMemoryAnswer(next, {
          label,
          value: val,
          personScope: 'self',
          mode: 'add',
          now,
        });
      }
      await persist(next);
    },
    [persist],
  );

  const upsert = useCallback(
    async (input: {
      label: string;
      value: string;
      personScope?: PersonScope;
      mode?: 'add' | 'replace';
      replaceAnswerId?: string;
      sourceDomain?: string;
    }) => {
      const latest = await loadMemory();
      const next = upsertMemoryAnswer(latest, input);
      await persist(next);
    },
    [persist],
  );

  const removeAnswer = useCallback(
    async (questionKey: string, answerId: string) => {
      const latest = await loadMemory();
      const next = deleteMemoryAnswer(latest, questionKey, answerId);
      await persist(next);
    },
    [persist],
  );

  const removeEntry = useCallback(
    async (questionKey: string) => {
      const latest = await loadMemory();
      const next = deleteMemoryEntry(latest, questionKey);
      await persist(next);
    },
    [persist],
  );

  const eraseAll = useCallback(async () => {
    const empty = await clearMemory();
    setMemory(empty);
  }, []);

  const allowSite = useCallback(
    async (domain: string) => {
      const latest = await loadMemory();
      const next = allowSiteForRemember(latest, domain);
      await persist(next);
    },
    [persist],
  );

  return {
    memory,
    hydrated,
    saveBasics,
    upsert,
    removeAnswer,
    removeEntry,
    eraseAll,
    allowSite,
  };
}
