import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  coerceConsent,
  CONSENT_KEY,
  CURRENT_CONSENT_VERSION,
  grantConsent,
  hasValidConsent,
  isConsented,
  loadConsent,
  PRIVACY_URL,
  revokeConsent,
} from '~/shared/consent';
import {
  emptyMemoryStore,
  loadMemory,
  MEMORY_KEY,
  recordTabFilledValues,
  runOneTimeLegacyUpgrade,
  savePendingRemember,
  upsertMemoryAnswer,
} from '~/shared/memory';
import { DEFAULT_SETTINGS, SETTINGS_KEY } from '~/shared/settings';
import {
  emptySolveSession,
  emptyTabSession,
  loadTabSession,
  patchTabSession,
} from '~/shared/tab-session';

describe('consent storage and version gating', () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;
  let localStored: Record<string, unknown> = {};
  let sessionStored: Record<string, unknown> = {};
  let changeListeners: ((changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void)[] = [];

  const emitChanges = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ) => {
    for (const listener of [...changeListeners]) listener(changes, areaName);
  };

  beforeEach(() => {
    localStored = {};
    sessionStored = {};
    changeListeners = [];
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async (keys: string | string[] | null) => {
            if (keys === null) return { ...localStored };
            const list = Array.isArray(keys) ? keys : [keys];
            const out: Record<string, unknown> = {};
            for (const key of list) {
              if (key in localStored) out[key] = localStored[key];
            }
            return out;
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            const changes: Record<string, chrome.storage.StorageChange> = {};
            for (const [key, value] of Object.entries(items)) {
              changes[key] = { oldValue: localStored[key], newValue: value };
              localStored[key] = value;
            }
            emitChanges(changes, 'local');
          }),
          remove: vi.fn(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            const changes: Record<string, chrome.storage.StorageChange> = {};
            for (const key of list) {
              if (key in localStored) {
                changes[key] = { oldValue: localStored[key], newValue: undefined };
                delete localStored[key];
              }
            }
            if (Object.keys(changes).length > 0) emitChanges(changes, 'local');
          }),
        },
        session: {
          get: vi.fn(async (keys: string | string[] | null) => {
            if (keys === null) return { ...sessionStored };
            const list = Array.isArray(keys) ? keys : [keys];
            const out: Record<string, unknown> = {};
            for (const key of list) {
              if (key in sessionStored) out[key] = sessionStored[key];
            }
            return out;
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            const changes: Record<string, chrome.storage.StorageChange> = {};
            for (const [key, value] of Object.entries(items)) {
              changes[key] = { oldValue: sessionStored[key], newValue: value };
              sessionStored[key] = value;
            }
            emitChanges(changes, 'session');
          }),
          remove: vi.fn(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            const changes: Record<string, chrome.storage.StorageChange> = {};
            for (const key of list) {
              if (key in sessionStored) {
                changes[key] = { oldValue: sessionStored[key], newValue: undefined };
                delete sessionStored[key];
              }
            }
            if (Object.keys(changes).length > 0) emitChanges(changes, 'session');
          }),
          clear: vi.fn(async () => {
            const changes: Record<string, chrome.storage.StorageChange> = {};
            for (const key of Object.keys(sessionStored)) {
              changes[key] = { oldValue: sessionStored[key], newValue: undefined };
            }
            sessionStored = {};
            if (Object.keys(changes).length > 0) emitChanges(changes, 'session');
          }),
        },
        onChanged: {
          addListener: vi.fn((fn: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void) => {
            changeListeners.push(fn);
          }),
          removeListener: vi.fn((fn: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void) => {
            changeListeners = changeListeners.filter((entry) => entry !== fn);
          }),
        },
      },
    };
  });

  afterEach(() => {
    (globalThis as { chrome?: unknown }).chrome = originalChrome;
    vi.restoreAllMocks();
  });

  it('points to the public PRIVACY.md page', () => {
    expect(PRIVACY_URL).toBe('https://github.com/tilouc/tabwhisker/blob/main/PRIVACY.md');
  });

  it('rejects missing, invalid, or older consent records', () => {
    expect(coerceConsent(undefined)).toBeNull();
    expect(coerceConsent(null)).toBeNull();
    expect(coerceConsent({})).toBeNull();
    expect(coerceConsent({ version: 0, date: '2026-12-27T00:00:00.000Z' })).toBeNull();
    expect(coerceConsent({ version: CURRENT_CONSENT_VERSION, date: '' })).toBeNull();
    expect(coerceConsent({ version: CURRENT_CONSENT_VERSION, date: 'not-a-date' })).toBeNull();
    expect(hasValidConsent({ version: 0, date: '2026-12-27T00:00:00.000Z' })).toBe(false);
    expect(hasValidConsent({ version: CURRENT_CONSENT_VERSION, date: '2026-12-27T00:00:00.000Z' })).toBe(true);
  });

  it('saves version and ISO date on grantConsent and removes only consent on revokeConsent', async () => {
    expect(await isConsented()).toBe(false);
    expect(await loadConsent()).toBeNull();

    const fixed = new Date('2026-12-27T02:00:00.000Z');
    const saved = await grantConsent(fixed);
    expect(saved).toEqual({
      version: CURRENT_CONSENT_VERSION,
      date: '2026-12-27T02:00:00.000Z',
    });
    expect(localStored[CONSENT_KEY]).toEqual(saved);
    expect(Object.keys(localStored)).toEqual([CONSENT_KEY]);
    expect(await isConsented()).toBe(true);

    // Keep memory untouched when withdrawing consent.
    const mem = upsertMemoryAnswer(emptyMemoryStore(), {
      label: 'email',
      value: 'louis@ecole.fr',
      personScope: 'self',
    });
    localStored[MEMORY_KEY] = mem;

    await revokeConsent();
    expect(await isConsented()).toBe(false);
    expect(CONSENT_KEY in localStored).toBe(false);
    expect((await loadMemory()).entries['self:email']?.answers[0]?.value).toBe('louis@ecole.fr');
  });

  it('preserves existing memory from an older version while still requiring consent', async () => {
    const existing = upsertMemoryAnswer(emptyMemoryStore(), {
      label: 'city',
      value: 'Lille',
      personScope: 'self',
    });
    localStored[MEMORY_KEY] = existing;
    localStored[CONSENT_KEY] = { version: 0, date: '2025-01-01T00:00:00.000Z' };

    expect(await isConsented()).toBe(false);
    await runOneTimeLegacyUpgrade();
    expect((await loadMemory()).entries['self:city']?.answers[0]?.value).toBe('Lille');
  });

  it('clears all session storage on withdrawal and blocks every session storage write while unconsented while keeping memory and settings', async () => {
    await grantConsent(new Date('2026-12-27T02:00:00.000Z'));
    const mem = upsertMemoryAnswer(emptyMemoryStore(), {
      label: 'email',
      value: 'louis@ecole.fr',
      personScope: 'self',
    });
    const settings = { ...DEFAULT_SETTINGS, aiNotes: 'keep my notes' };
    localStored[MEMORY_KEY] = mem;
    localStored[SETTINGS_KEY] = settings;

    await patchTabSession(1, {
      solve: {
        ...emptySolveSession(),
        note: 'draftquokka',
        entries: [
          { id: 1, role: 'user', text: 'ou trouver un stage quokka' },
          { id: 2, role: 'assistant', text: 'voici une piste quokka' },
        ],
      },
    });
    await recordTabFilledValues(1, { memory: [{ value: '06 12 34 56 78', category: 'phone' }] });
    await savePendingRemember(1, {
      topDomain: 'jobs.example.fr',
      submitted: true,
      shownAfterSubmit: true,
      updatedAt: Date.now(),
      items: [
        {
          questionKey: 'self:city',
          displayLabel: 'city',
          personScope: 'self',
          value: 'Lille',
          checked: true,
          isConflict: false,
          mode: 'add',
        },
      ],
    });

    expect(JSON.stringify(sessionStored)).toContain('quokka');

    // Simulate withdrawal
    await revokeConsent();
    await chrome.storage.session.clear();

    // Simulate late writes from an open window or background helper while unconsented
    await patchTabSession(1, { solve: { ...emptySolveSession(), note: 'latequokkadraft' } });
    await recordTabFilledValues(1, { ai: ['latequokkafill'] });
    await savePendingRemember(1, {
      topDomain: 'jobs.example.fr',
      submitted: true,
      shownAfterSubmit: true,
      updatedAt: Date.now(),
      items: [
        {
          questionKey: 'self:city',
          displayLabel: 'city',
          personScope: 'self',
          value: 'quokkacity',
          checked: true,
          isConflict: false,
          mode: 'add',
        },
      ],
    });

    expect(Object.keys(sessionStored)).toEqual([]);
    expect(JSON.stringify(sessionStored)).not.toContain('quokka');
    expect(await loadTabSession(1)).toEqual(emptyTabSession());
    expect(localStored[MEMORY_KEY]).toEqual(mem);
    expect(localStored[SETTINGS_KEY]).toEqual(settings);
  });
});
