import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  coerceMemoryStore,
  computeFormMatchContext,
  deleteMemoryAnswer,
  deleteMemoryEntry,
  detectPersonScope,
  emptyMemoryStore,
  isFieldVisiblyFillable,
  loadMemory,
  MEMORY_KEY,
  OLD_SITE_CACHE_KEY,
  redactTextForAi,
  runOneTimeLegacyUpgrade,
  splitLegacyProfile,
  topLevelDomain,
  upsertMemoryAnswer,
  type FieldVisibilityState,
} from '~/shared/memory';

function makeVisibleState(overrides: Partial<FieldVisibilityState> = {}): FieldVisibilityState {
  return {
    hasHiddenAttr: false,
    display: 'block',
    visibility: 'visible',
    opacity: 1,
    rect: { left: 100, top: 100, right: 400, bottom: 136, width: 300, height: 36 },
    scrollX: 0,
    scrollY: 0,
    documentWidth: 1280,
    documentHeight: 800,
    viewportWidth: 1280,
    viewportHeight: 800,
    clipHidden: false,
    coveredByOtherElement: false,
    ...overrides,
  };
}

describe('splitLegacyProfile', () => {
  it('routes guarantor/emergency lines to that person scope and unclear prose to aiNotes', () => {
    const raw = [
      'name: lea martin',
      'guarantor phone: 06 44 55 66 77',
      'téléphone du garant : 06 88 77 66 55',
      'emergency contact email: mom@example.fr',
      'tone: concise and friendly',
      'looking for a summer internship in web dev.',
      'password: should-never-be-kept',
    ].join('\n');

    const { memory, aiNotes } = splitLegacyProfile(raw, 1000);
    expect(memory.entries['self:name']?.answers[0]?.value).toBe('lea martin');
    expect(memory.entries['self:phone']).toBeUndefined();
    expect(memory.entries['self:email']).toBeUndefined();
    expect(memory.entries['guarantor:phone']?.answers.map((a) => a.value)).toEqual([
      '06 44 55 66 77',
      '06 88 77 66 55',
    ]);
    expect(memory.entries['emergency:email']?.answers[0]?.value).toBe('mom@example.fr');
    expect(aiNotes).toBe('tone: concise and friendly\nlooking for a summer internship in web dev.');
    expect(aiNotes).not.toContain('should-never-be-kept');
  });
});

describe('redactTextForAi', () => {
  it('redacts saved emails, phones, addresses, and long answers while keeping city names intact', () => {
    const longAnswer = 'I have always wanted to join this engineering team because '.repeat(3);
    let mem = emptyMemoryStore();
    mem = upsertMemoryAnswer(mem, { label: 'email', value: 'lea.secret@ecole.fr', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'phone', value: '06 12 34 56 78', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'address', value: '14 rue nationale, 59000 lille', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'city', value: 'lille', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'motivation', value: longAnswer, personScope: 'self' });

    const out = redactTextForAi(
      `Internship based in lille. HR contact lea.secret@ecole.fr or 0612345678. ${longAnswer}`,
      mem,
    );
    expect(out).toContain('Internship based in lille.');
    expect(out).not.toContain('lea.secret@ecole.fr');
    expect(out).not.toContain('0612345678');
    expect(out).not.toContain(longAnswer.trim());
  });
});

describe('legacy v1.0.0 memory compatibility', () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;

  afterEach(() => {
    (globalThis as { chrome?: unknown }).chrome = originalChrome;
  });

  it('preserves saved entries while dropping ignoredSites and sitePreferences', () => {
    const raw = {
      entries: {
        'self:city': {
          questionKey: 'self:city',
          displayLabel: 'city',
          personScope: 'self',
          answers: [{ id: 'a1', value: 'Lille', updatedAt: 10 }],
        },
      },
      sitePreferences: { 'jobs.fr': { 'self:city': 'a1' } },
      ignoredSites: ['noisy.fr'],
    };
    const coerced = coerceMemoryStore(raw);
    expect(coerced.entries['self:city']?.answers[0]?.value).toBe('Lille');
    expect('sitePreferences' in coerced).toBe(false);
    expect('ignoredSites' in coerced).toBe(false);
  });

  it('erases old site-cache without migrating it and splits autofillProfile once', async () => {
    const localData: Record<string, unknown> = {
      [OLD_SITE_CACHE_KEY]: { 'https://a.com/': { siteKey: 'https://a.com/', rules: {} } },
      settings: {
        siteCacheEnabled: true,
        autofillProfile: 'name: lea\nguarantor phone: 06 77 88 99 00\nstyle: short',
      },
    };
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            const out: Record<string, unknown> = {};
            for (const k of list) if (k in localData) out[k] = localData[k];
            return out;
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(localData, items);
          }),
          remove: vi.fn(async (key: string) => {
            delete localData[key];
          }),
        },
      },
    };

    await runOneTimeLegacyUpgrade();
    expect(OLD_SITE_CACHE_KEY in localData).toBe(false);
    const mem = await loadMemory();
    expect(mem.entries['self:name']?.answers[0]?.value).toBe('lea');
    expect(mem.entries['guarantor:phone']?.answers[0]?.value).toBe('06 77 88 99 00');
    expect(mem.entries['self:phone']).toBeUndefined();
    const nextSettings = localData.settings as Record<string, unknown>;
    expect('siteCacheEnabled' in nextSettings).toBe(false);
    expect('autofillProfile' in nextSettings).toBe(false);
    expect(nextSettings.aiNotes).toBe('style: short');
    expect(MEMORY_KEY in localData).toBe(true);
  });
});

describe('memory CRUD, person scope, and visibility helpers', () => {
  it('adds, edits (replaces), and deletes answers and entries cleanly', () => {
    let mem = emptyMemoryStore();
    mem = upsertMemoryAnswer(mem, { label: 'city', value: 'Lille', personScope: 'self', now: 1 });
    const ansId = mem.entries['self:city']!.answers[0]!.id;
    mem = upsertMemoryAnswer(mem, {
      label: 'city',
      value: 'Lyon',
      personScope: 'self',
      mode: 'replace',
      replaceAnswerId: ansId,
      now: 2,
    });
    expect(mem.entries['self:city']?.answers[0]?.value).toBe('Lyon');

    mem = deleteMemoryAnswer(mem, 'self:city', ansId);
    expect(mem.entries['self:city']).toBeUndefined();

    mem = upsertMemoryAnswer(mem, { label: 'school', value: 'EPITECH', personScope: 'self', now: 3 });
    mem = deleteMemoryEntry(mem, 'self:school');
    expect(mem.entries['self:school']).toBeUndefined();
  });

  it('detects person scopes and computes form match context accurately', () => {
    expect(detectPersonScope('phone', 'guarantor')).toBe('guarantor');
    expect(detectPersonScope('email', 'emergency contact')).toBe('emergency');
    expect(detectPersonScope('first name', 'about you')).toBe('self');

    const ctx = computeFormMatchContext(
      { kind: 'text', inputType: 'text', label: 'last name', section: 'about you' },
      [
        { kind: 'text', inputType: 'text', label: 'first name', section: 'about you' },
        { kind: 'text', inputType: 'text', label: 'last name', section: 'about you' },
      ],
    );
    expect(ctx.hasSiblingFirstName).toBe(true);
    expect(ctx.hasCardFieldInForm).toBe(false);
  });

  it('rejects hidden, transparent, clip-hidden, off-page, and covered fields while allowing below-fold fields', () => {
    expect(isFieldVisiblyFillable(makeVisibleState())).toBe(true);
    expect(isFieldVisiblyFillable(makeVisibleState({ hasHiddenAttr: true }))).toBe(false);
    expect(isFieldVisiblyFillable(makeVisibleState({ display: 'none' }))).toBe(false);
    expect(isFieldVisiblyFillable(makeVisibleState({ visibility: 'hidden' }))).toBe(false);
    expect(isFieldVisiblyFillable(makeVisibleState({ opacity: 0 }))).toBe(false);
    expect(isFieldVisiblyFillable(makeVisibleState({ clipHidden: true }))).toBe(false);
    expect(isFieldVisiblyFillable(makeVisibleState({ coveredByOtherElement: true }))).toBe(false);
    expect(
      isFieldVisiblyFillable(
        makeVisibleState({ rect: { left: -9999, top: 10, right: -9699, bottom: 46, width: 300, height: 36 } }),
      ),
    ).toBe(false);
    expect(
      isFieldVisiblyFillable(
        makeVisibleState({
          rect: { left: 100, top: 1400, right: 400, bottom: 1436, width: 300, height: 36 },
          documentHeight: 2400,
          viewportHeight: 800,
          coveredByOtherElement: true,
        }),
      ),
    ).toBe(true);
  });

  it('extracts short lowercase top-level domain cleanly and keeps snapshot host-ref check', () => {
    expect(topLevelDomain('https://www.acme.fr/jobs/123?ref=x')).toBe('acme.fr');
    expect(topLevelDomain('http://127.0.0.1:4123/apply')).toBe('127.0.0.1');
    expect(topLevelDomain('chrome://settings')).toBeNull();

    const snapshotSrc = readFileSync('src/content/snapshot.ts', 'utf8');
    expect(snapshotSrc).toContain('if (hostEl && (hit === hostEl || hostEl.contains(hit))) continue;');
    expect(snapshotSrc).not.toContain("hit.id === 'tabwhisker-host'");
  });
});
