import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { prepareChatFollowUp } from '~/app/tabs/shared';
import type { DomSnapshot } from '~/shared/autofill';
import {
  buildMemoryPlan,
  buildRememberCandidates,
  clearPendingRemember,
  clearTabFilledValues,
  computeFormMatchContext,
  deleteMemoryAnswer,
  emptyMemoryStore,
  emptyTabFilledValues,
  filledValuesSessionKey,
  hasKnownPersonField,
  ignoreSiteForRemember,
  isApplicationTitle,
  isCardLikeField,
  isFieldVisiblyFillable,
  isLongAnswer,
  loadMemory,
  loadPendingRemember,
  loadTabFilledValues,
  matchFieldFromMemory,
  MEMORY_KEY,
  mergePendingRemember,
  mergeTabFilledValues,
  needsLightCatOutline,
  OLD_SITE_CACHE_KEY,
  pendingRememberSessionKey,
  recordTabFilledValues,
  redactSnapshotForAi,
  runOneTimeLegacyUpgrade,
  savePendingRemember,
  setSitePreferredAnswer,
  splitLegacyProfile,
  stripMemoryMatchedFields,
  topLevelDomain,
  transitionPendingRemember,
  upsertMemoryAnswer,
  type FieldVisibilityState,
} from '~/shared/memory';
import { DEFAULT_SETTINGS } from '~/shared/settings';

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
    documentHeight: 2400,
    viewportWidth: 1280,
    viewportHeight: 800,
    clipHidden: false,
    coveredByOtherElement: false,
    ...overrides,
  };
}

describe('stage 1 tracer: 4 known profile fields + 1 unknown question with no ai', () => {
  it('returns 4 ready · 1 unknown, leaves the motivation field empty, and works cross-site', () => {
    const legacy = [
      'name: lea martin',
      'email: lea.martin@ecole.fr',
      'phone: 06 12 34 56 78',
      'city: lille',
    ].join('\n');

    const { memory, aiNotes } = splitLegacyProfile(legacy, 1_000, 'site-a.fr');
    expect(aiNotes).toBe('');

    const formOnSiteB: DomSnapshot = {
      snapshotId: 'snap-1',
      url: 'https://jobs.site-b.fr/apply',
      title: 'internship application',
      viewport: { width: 1280, height: 800 },
      truncated: false,
      fields: [
        {
          index: 1,
          kind: 'text',
          inputType: 'text',
          label: 'full name *',
          rect: { x: 100, y: 100, w: 300, h: 36 },
        },
        {
          index: 2,
          kind: 'text',
          inputType: 'email',
          label: 'email address',
          rect: { x: 100, y: 150, w: 300, h: 36 },
        },
        {
          index: 3,
          kind: 'text',
          inputType: 'tel',
          label: 'téléphone',
          rect: { x: 100, y: 200, w: 300, h: 36 },
        },
        {
          index: 4,
          kind: 'text',
          inputType: 'text',
          label: 'ville actuelle',
          rect: { x: 100, y: 250, w: 300, h: 36 },
        },
        {
          index: 5,
          kind: 'textarea',
          label: 'why do you want to join us?',
          rect: { x: 100, y: 310, w: 400, h: 120 },
        },
      ],
    };

    const result = buildMemoryPlan(formOnSiteB, memory, {
      topLevelDomain: 'site-b.fr',
      allowMemory: true,
    });

    expect(result.readyCount).toBe(4);
    expect(result.unknownCount).toBe(1);
    expect(result.unknownFieldIndices).toEqual([5]);
    expect(result.plan?.actions.map((a) => ({ index: a.index, value: a.value }))).toEqual([
      { index: 1, value: 'lea martin' },
      { index: 2, value: 'lea.martin@ecole.fr' },
      { index: 3, value: '06 12 34 56 78' },
      { index: 4, value: 'lille' },
    ]);
  });

  it('returns nothing when memory is empty', () => {
    const snap: DomSnapshot = {
      snapshotId: 'snap-empty',
      url: 'https://example.com/form',
      title: 'form',
      viewport: { width: 1280, height: 800 },
      truncated: false,
      fields: [
        {
          index: 1,
          kind: 'text',
          inputType: 'text',
          label: 'name',
          rect: { x: 10, y: 10, w: 200, h: 36 },
        },
      ],
    };
    const result = buildMemoryPlan(snap, emptyMemoryStore(), {
      topLevelDomain: 'example.com',
      allowMemory: true,
    });
    expect(result.readyCount).toBe(0);
    expect(result.unknownCount).toBe(1);
    expect(result.plan).toBeNull();
  });
});

describe('matchFieldFromMemory (primary pure seam)', () => {
  it('matches normalized labels, EN/FR synonyms, and autocomplete fallback while refusing ambiguity', () => {
    const { memory } = splitLegacyProfile('phone: 06 12 34 56 78\ncity: lille', 1000);

    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'tel', label: 'Tél. (obligatoire) *' },
        memory,
        { topLevelDomain: 'acme.fr', allowMemory: true },
      )?.value,
    ).toBe('06 12 34 56 78');

    // autocomplete fallback when label is unclear
    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'text', label: 'contact', autocomplete: 'tel' },
        memory,
        { topLevelDomain: 'acme.fr', allowMemory: true },
      )?.value,
    ).toBe('06 12 34 56 78');

    // ambiguity: "ville de naissance" must NOT receive "lille" (current city)
    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'text', label: 'ville de naissance' },
        memory,
        { topLevelDomain: 'acme.fr', allowMemory: true },
      ),
    ).toBeNull();

    // already filled field returns null
    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'text', label: 'ville', value: 'paris' },
        memory,
        { topLevelDomain: 'acme.fr', allowMemory: true },
      ),
    ).toBeNull();

    // excluded control kinds return null
    for (const kind of ['select', 'checkbox', 'radio', 'date', 'contenteditable'] as const) {
      expect(
        matchFieldFromMemory(
          { kind, label: 'city' },
          memory,
          { topLevelDomain: 'acme.fr', allowMemory: true },
        ),
      ).toBeNull();
    }
    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'search', label: 'city' },
        memory,
        { topLevelDomain: 'acme.fr', allowMemory: true },
      ),
    ).toBeNull();
  });

  it('never mixes someone else details with mine', () => {
    let store = emptyMemoryStore();
    store = upsertMemoryAnswer(store, { label: 'phone', value: '06 11 11 11 11', personScope: 'self' });
    store = upsertMemoryAnswer(store, { label: 'name', value: 'lea martin', personScope: 'self' });
    store = upsertMemoryAnswer(store, { label: 'email', value: 'lea@ecole.fr', personScope: 'self' });
    store = upsertMemoryAnswer(store, {
      label: 'téléphone du garant',
      value: '06 99 99 99 99',
      personScope: 'guarantor',
    });

    // my details never pop up in third-party fields
    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'tel', label: "téléphone du contact d'urgence" },
        store,
        { topLevelDomain: 'logement.fr', allowMemory: true },
      ),
    ).toBeNull();
    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'text', label: 'nom du père' },
        store,
        { topLevelDomain: 'ecole.fr', allowMemory: true },
      ),
    ).toBeNull();
    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'email', label: 'email du référent' },
        store,
        { topLevelDomain: 'stage.fr', allowMemory: true },
      ),
    ).toBeNull();
    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'tel', label: 'phone', section: 'Emergency contact' },
        store,
        { topLevelDomain: 'acme.fr', allowMemory: true },
      ),
    ).toBeNull();

    // guarantor phone matches guarantor phone, never my own phone
    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'tel', label: 'guarantor phone' },
        store,
        { topLevelDomain: 'logement.fr', allowMemory: true },
      )?.value,
    ).toBe('06 99 99 99 99');
    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'tel', label: 'phone' },
        store,
        { topLevelDomain: 'logement.fr', allowMemory: true },
      )?.value,
    ).toBe('06 11 11 11 11');
  });

  it('tracks per-site preferred answer by unique id and prunes preference on delete', () => {
    let store = emptyMemoryStore();
    store = upsertMemoryAnswer(store, {
      label: 'email',
      value: 'lea@gmail.com',
      personScope: 'self',
      now: 1000,
    });
    store = upsertMemoryAnswer(store, {
      label: 'email',
      value: 'lea@ecole.fr',
      personScope: 'self',
      mode: 'add',
      now: 2000,
    });
    const entry = store.entries['self:email']!;
    expect(entry.answers).toHaveLength(2);
    const gmailId = entry.answers.find((a) => a.value === 'lea@gmail.com')!.id;
    const ecoleId = entry.answers.find((a) => a.value === 'lea@ecole.fr')!.id;

    store = setSitePreferredAnswer(store, 'https://www.mon-ecole.fr/apply', 'self:email', gmailId);
    // site preference beats recency
    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'email', label: 'email' },
        store,
        { topLevelDomain: 'mon-ecole.fr', allowMemory: true },
      )?.value,
    ).toBe('lea@gmail.com');

    // another site defaults to most recent
    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'email', label: 'email' },
        store,
        { topLevelDomain: 'autre-site.fr', allowMemory: true },
      )?.value,
    ).toBe('lea@ecole.fr');

    // deleting ecoleId does not corrupt gmailId preference
    store = deleteMemoryAnswer(store, 'self:email', ecoleId);
    expect(store.sitePreferences['mon-ecole.fr']?.['self:email']).toBe(gmailId);

    // deleting gmailId clears the site preference link
    store = deleteMemoryAnswer(store, 'self:email', gmailId);
    expect(store.sitePreferences['mon-ecole.fr']).toBeUndefined();
  });

  it('caps answers per question at 5 and treats strictly > 100 chars as long', () => {
    let store = emptyMemoryStore();
    for (let i = 1; i <= 7; i += 1) {
      store = upsertMemoryAnswer(store, {
        label: 'school',
        value: `university ${i}`,
        personScope: 'self',
        mode: 'add',
        now: i * 1000,
      });
    }
    expect(store.entries['self:school']?.answers).toHaveLength(5);

    expect(isLongAnswer('12 rue de la paix\n59000 lille')).toBe(false);
    expect(isLongAnswer('a'.repeat(100))).toBe(false);
    expect(isLongAnswer('a'.repeat(101))).toBe(true);
  });

  it('returns null on passwords, cards, one-time codes, blocked sites, quizzes, and emails', () => {
    let store = emptyMemoryStore();
    store = upsertMemoryAnswer(store, { label: 'email', value: 'lea@ecole.fr', personScope: 'self' });
    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'email', label: 'email' },
        store,
        { topLevelDomain: 'quiz.example', allowMemory: false },
      ),
    ).toBeNull();
    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'text', label: 'email', autocomplete: 'one-time-code' },
        store,
        { topLevelDomain: 'example.com', allowMemory: true },
      ),
    ).toBeNull();
    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'text', label: 'password' },
        store,
        { topLevelDomain: 'example.com', allowMemory: true },
      ),
    ).toBeNull();
  });
});

describe('splitLegacyProfile (correction 5: ownership & unclear lines -> notes)', () => {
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

describe('AI privacy boundary, indirect-leak redaction & worker restart survival', () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;

  afterEach(() => {
    (globalThis as { chrome?: unknown }).chrome = originalChrome;
    vi.restoreAllMocks();
  });

  it('never sends memory rows to AI and preserves city context like lille in page text', async () => {
    const longAnswer = 'I have always wanted to join this engineering team because '.repeat(3);
    let mem = emptyMemoryStore();
    mem = upsertMemoryAnswer(mem, { label: 'email', value: 'lea.secret@ecole.fr', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'phone', value: '06 12 34 56 78', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'address', value: '14 rue nationale, 59000 lille', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'city', value: 'lille', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'motivation', value: longAnswer, personScope: 'self' });

    const snap: DomSnapshot = {
      snapshotId: 's-ai',
      url: 'https://jobs.acme.fr/offer',
      title: 'Developer internship in lille',
      viewport: { width: 1280, height: 800 },
      truncated: false,
      pageText: `Internship based in lille. HR contact lea.secret@ecole.fr or 0612345678. ${longAnswer}`,
      fields: [
        { index: 1, kind: 'text', inputType: 'email', label: 'email', value: 'lea.secret@ecole.fr', rect: { x: 0, y: 0, w: 200, h: 30 } },
        { index: 2, kind: 'text', inputType: 'text', label: 'city', value: 'lille', rect: { x: 0, y: 40, w: 200, h: 30 } },
        { index: 3, kind: 'textarea', label: 'extra question', rect: { x: 0, y: 80, w: 300, h: 80 } },
      ],
    };

    const filled = {
      memory: [
        { value: 'lea.secret@ecole.fr', category: 'email' as const },
        { value: '06 12 34 56 78', category: 'phone' as const },
        { value: 'lille', category: 'city' as const },
      ],
      ai: [],
    };

    const stripped = stripMemoryMatchedFields(snap, mem, { topLevelDomain: 'acme.fr', allowMemory: true });
    const redacted = redactSnapshotForAi(stripped, mem, filled);
    expect(redacted.fields.map((f) => f.index)).toEqual([3]);
    expect(redacted.pageText).toContain('Internship based in lille.');
    expect(redacted.pageText).not.toContain('lea.secret@ecole.fr');
    expect(redacted.pageText).not.toContain('0612345678');
    expect(redacted.pageText).not.toContain(longAnswer.trim());

    // User's own typed chat message is NEVER altered.
    const prepared = await prepareChatFollowUp({
      text: 'I live in lille and my phone is 06 12 34 56 78',
      activeShots: [],
      activeTabs: [],
      activeFiles: [],
      priorEntries: [],
      shotParts: () => [],
      mode: 'solve',
      activeAutofillScope: 'page',
      settings: {
        autofillMode: 'suggest',
        blockedDomains: DEFAULT_SETTINGS.blockedDomains,
        replyLanguage: 'auto',
        aiNotes: 'prefer short replies',
      },
      memory: mem,
      filledValues: filled,
      latestSnapshot: () => snap,
      fetchSnapshot: async () => snap,
      lang: 'en',
    });

    const promptText = prepared.turns[0]?.parts.map((p) => (p.kind === 'text' ? p.text : '')).join('') ?? '';
    expect(promptText).toContain('I live in lille and my phone is 06 12 34 56 78');
    expect(promptText).toContain('prefer short replies');
    expect(promptText).not.toContain('14 rue nationale');
  });

  it('persists filled phone value in chrome.storage.session across a simulated service-worker restart', async () => {
    let sessionData: Record<string, unknown> = {};
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async () => ({
            consent: { version: 1, date: '2026-12-27T00:00:00.000Z' },
          })),
        },
        session: {
          get: vi.fn(async (key: string) => ({ [key]: sessionData[key] })),
          set: vi.fn(async (items: Record<string, unknown>) => {
            sessionData = { ...sessionData, ...items };
          }),
          remove: vi.fn(async (key: string) => {
            delete sessionData[key];
          }),
        },
      },
    };

    await recordTabFilledValues(77, {
      memory: [{ value: '06 55 44 33 22', category: 'phone' }],
      ai: ['ai draft reply'],
    });
    expect(sessionData[filledValuesSessionKey(77)]).toBeDefined();

    // Simulate worker restart by re-importing the module cleanly while chrome.storage.session survives.
    vi.resetModules();
    const restarted = await import('~/shared/memory');
    const loaded = await restarted.loadTabFilledValues(77);
    expect(loaded.memory).toEqual([{ value: '06 55 44 33 22', category: 'phone' }]);
    expect(loaded.ai).toEqual(['ai draft reply']);

    const snap: DomSnapshot = {
      snapshotId: 's-restart',
      url: 'https://jobs.example.fr/apply',
      title: 'Job',
      viewport: { width: 1280, height: 800 },
      truncated: false,
      pageText: 'Applicant phone: 06 55 44 33 22',
      fields: [{ index: 1, kind: 'text', inputType: 'tel', label: 'phone', value: '06 55 44 33 22', rect: { x: 0, y: 0, w: 200, h: 30 } }],
    };
    const afterRestart = restarted.redactSnapshotForAi(snap, restarted.emptyMemoryStore(), loaded);
    expect(afterRestart.fields[0]?.value).toBe('');
    expect(afterRestart.pageText).not.toContain('06 55 44 33 22');

    // Clearing on tab close removes session record.
    await clearTabFilledValues(77);
    expect(await loadTabFilledValues(77)).toEqual({ memory: [], ai: [] });
  });
});

describe('one-time legacy upgrade (erase site-cache + split profile)', () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;

  afterEach(() => {
    (globalThis as { chrome?: unknown }).chrome = originalChrome;
  });

  it('erases old site-cache without migrating it and splits autofillProfile once', async () => {
    const localData: Record<string, unknown> = {
      [OLD_SITE_CACHE_KEY]: { 'https://a.com/': { siteKey: 'https://a.com/', rules: { 'text|||phone': { op: 'fill', value: '06 00 00 00 00', updatedAt: 1 } } } },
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

describe('visibility guard & topLevelDomain & isTrusted', () => {
  it('rejects hidden, transparent, clip-hidden, off-page, and covered fields while allowing below-fold fields', () => {
    expect(isFieldVisiblyFillable(makeVisibleState())).toBe(true);
    expect(isFieldVisiblyFillable(makeVisibleState({ hasHiddenAttr: true }))).toBe(false);
    expect(isFieldVisiblyFillable(makeVisibleState({ display: 'none' }))).toBe(false);
    expect(isFieldVisiblyFillable(makeVisibleState({ visibility: 'hidden' }))).toBe(false);
    expect(isFieldVisiblyFillable(makeVisibleState({ opacity: 0 }))).toBe(false);
    expect(isFieldVisiblyFillable(makeVisibleState({ clipHidden: true }))).toBe(false);
    expect(isFieldVisiblyFillable(makeVisibleState({ coveredByOtherElement: true }))).toBe(false);
    // negative off-page trap
    expect(
      isFieldVisiblyFillable(
        makeVisibleState({ rect: { left: -9999, top: 10, right: -9699, bottom: 46, width: 300, height: 36 } }),
      ),
    ).toBe(false);
    // normal field further down a scrollable page stays allowed for fill button
    expect(
      isFieldVisiblyFillable(
        makeVisibleState({
          rect: { left: 100, top: 1400, right: 400, bottom: 1436, width: 300, height: 36 },
          documentHeight: 2400,
          viewportHeight: 800,
          coveredByOtherElement: true, // not in viewport anyway
        }),
      ),
    ).toBe(true);
  });

  it('extracts short lowercase top-level domain cleanly', () => {
    expect(topLevelDomain('https://www.acme.fr/jobs/123?ref=x')).toBe('acme.fr');
    expect(topLevelDomain('http://127.0.0.1:4123/apply')).toBe('127.0.0.1');
    expect(topLevelDomain('chrome://settings')).toBeNull();
  });

  it('guards overlay Tab and Esc keydown handlers with event.isTrusted and snapshot ignores host only by ref', () => {
    const overlaySrc = readFileSync('src/content/overlay.ts', 'utf8');
    const onKeyDownBlock = overlaySrc.slice(overlaySrc.indexOf('const onKeyDown'), overlaySrc.indexOf('const attachListeners'));
    expect(onKeyDownBlock).toContain('if (!event.isTrusted) return;');

    const snapshotSrc = readFileSync('src/content/snapshot.ts', 'utf8');
    expect(snapshotSrc).toContain('if (hostEl && (hit === hostEl || hostEl.contains(hit))) continue;');
    expect(snapshotSrc).not.toContain("hit.id === 'tabwhisker-host'");
  });
});

describe('corrections before stage 2: points 1 to 3', () => {
  it('point 1: handles first name, last name, full name composition, nom et prénom order, form context, autocomplete precedence, and 2-word split only', () => {
    // 1a. Two separate fields stored (first name + last name) -> full name built from both
    let mem = emptyMemoryStore();
    mem = upsertMemoryAnswer(mem, { label: 'first name', value: 'Louis', personScope: 'self', now: 1000 });
    mem = upsertMemoryAnswer(mem, { label: 'last name', value: 'Camara', personScope: 'self', now: 1000 });

    expect(
      matchFieldFromMemory({ kind: 'text', inputType: 'text', label: 'full name' }, mem, {
        topLevelDomain: 'site.fr',
        allowMemory: true,
      })?.value,
    ).toBe('Louis Camara');
    expect(
      matchFieldFromMemory({ kind: 'text', inputType: 'text', label: 'nom complet' }, mem, {
        topLevelDomain: 'site.fr',
        allowMemory: true,
      })?.value,
    ).toBe('Louis Camara');
    expect(
      matchFieldFromMemory({ kind: 'text', inputType: 'text', label: 'prénom et nom' }, mem, {
        topLevelDomain: 'site.fr',
        allowMemory: true,
      })?.value,
    ).toBe('Louis Camara');
    expect(
      matchFieldFromMemory({ kind: 'text', inputType: 'text', label: 'nom et prénom' }, mem, {
        topLevelDomain: 'site.fr',
        allowMemory: true,
      })?.value,
    ).toBe('Camara Louis');

    // 1b. French form with Prénom * and Nom * -> Nom means last name, Prénom means first name
    const frForm: DomSnapshot = {
      snapshotId: 'snap-fr',
      url: 'https://jobs.example.fr/apply',
      title: 'Candidature',
      viewport: { width: 1280, height: 800 },
      truncated: false,
      fields: [
        { index: 1, kind: 'text', inputType: 'text', label: 'Prénom *', rect: { x: 0, y: 0, w: 200, h: 30 } },
        { index: 2, kind: 'text', inputType: 'text', label: 'Nom *', rect: { x: 0, y: 40, w: 200, h: 30 } },
      ],
    };
    const frPlan = buildMemoryPlan(frForm, mem, { topLevelDomain: 'example.fr', allowMemory: true });
    expect(frPlan.plan?.actions.map((a) => ({ index: a.index, value: a.value }))).toEqual([
      { index: 1, value: 'Louis' },
      { index: 2, value: 'Camara' },
    ]);

    // 1c. Standalone `nom` or `name` with NO first name field for the same person -> full name
    const singleNameForm: DomSnapshot = {
      snapshotId: 'snap-single',
      url: 'https://jobs.example.fr/apply',
      title: 'Contact',
      viewport: { width: 1280, height: 800 },
      truncated: false,
      fields: [
        { index: 1, kind: 'text', inputType: 'text', label: 'Nom', rect: { x: 0, y: 0, w: 200, h: 30 } },
      ],
    };
    expect(
      buildMemoryPlan(singleNameForm, mem, { topLevelDomain: 'example.fr', allowMemory: true }).plan?.actions[0]?.value,
    ).toBe('Louis Camara');

    // 1d. autocomplete="family-name" / "given-name" / "name" wins over unclear `nom` / `name`
    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'text', label: 'nom', autocomplete: 'family-name' },
        mem,
        { topLevelDomain: 'example.fr', allowMemory: true },
      )?.value,
    ).toBe('Camara');
    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'text', label: 'name', autocomplete: 'given-name' },
        mem,
        { topLevelDomain: 'example.fr', allowMemory: true },
      )?.value,
    ).toBe('Louis');
    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'text', label: 'nom', autocomplete: 'name' },
        mem,
        { topLevelDomain: 'example.fr', allowMemory: true },
      )?.value,
    ).toBe('Louis Camara');

    // 1e. Splitting old profile cuts full name ONLY when it has exactly 2 words
    const twoWords = splitLegacyProfile('name: Louis Camara', 1000);
    expect(twoWords.memory.entries['self:first_name']?.answers[0]?.value).toBe('Louis');
    expect(twoWords.memory.entries['self:last_name']?.answers[0]?.value).toBe('Camara');

    const threeWords = splitLegacyProfile('name: Serge Louis Camara', 1000);
    expect(threeWords.memory.entries['self:name']?.answers[0]?.value).toBe('Serge Louis Camara');
    expect(threeWords.memory.entries['self:first_name']).toBeUndefined();
    expect(threeWords.memory.entries['self:last_name']).toBeUndefined();
  });

  it('point 2: respects section and group titles (blocks wrong sections, allows normal ones)', () => {
    let mem = emptyMemoryStore();
    mem = upsertMemoryAnswer(mem, { label: 'first name', value: 'Louis', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'last name', value: 'Camara', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'city', value: 'lille', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'address', value: '12 rue nationale', personScope: 'self' });

    const ctx = { topLevelDomain: 'example.fr', allowMemory: true };
    // Must return nothing
    expect(matchFieldFromMemory({ kind: 'text', label: 'nom', section: 'votre entreprise' }, mem, ctx)).toBeNull();
    expect(matchFieldFromMemory({ kind: 'text', label: 'name', section: 'company' }, mem, ctx)).toBeNull();
    expect(matchFieldFromMemory({ kind: 'text', label: 'ville', section: 'lieu de naissance' }, mem, ctx)).toBeNull();
    expect(matchFieldFromMemory({ kind: 'text', label: 'ville', section: 'établissement' }, mem, ctx)).toBeNull();
    expect(matchFieldFromMemory({ kind: 'text', label: 'adresse', section: 'adresse de facturation' }, mem, ctx)).toBeNull();

    // Group works the same as section
    expect(matchFieldFromMemory({ kind: 'text', label: 'ville', group: 'lieu de naissance' }, mem, ctx)).toBeNull();
    expect(matchFieldFromMemory({ kind: 'text', label: 'nom', group: 'votre entreprise' }, mem, ctx)).toBeNull();

    // Normal titles keep working
    expect(matchFieldFromMemory({ kind: 'text', label: 'ville', section: 'état civil' }, mem, ctx)?.value).toBe('lille');
    expect(matchFieldFromMemory({ kind: 'text', label: 'ville', section: 'vos coordonnées' }, mem, ctx)?.value).toBe('lille');
    expect(matchFieldFromMemory({ kind: 'text', label: 'ville', section: 'personal information' }, mem, ctx)?.value).toBe('lille');
    expect(matchFieldFromMemory({ kind: 'text', label: 'ville', section: 'contact' }, mem, ctx)?.value).toBe('lille');
  });

  it('point 3: recognizes common FR/EN questions, refuses excluded ones, and refuses bare `title`', () => {
    let mem = emptyMemoryStore();
    mem = upsertMemoryAnswer(mem, { label: 'first name', value: 'Louis', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'last name', value: 'Camara', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'email', value: 'louis@ecole.fr', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'phone', value: '06 12 34 56 78', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'city', value: 'lille', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'company', value: 'acme', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'role', value: 'dev', personScope: 'self' });

    const ctx = { topLevelDomain: 'example.fr', allowMemory: true };
    // Must match
    expect(matchFieldFromMemory({ kind: 'text', inputType: 'tel', label: 'numéro de téléphone portable' }, mem, ctx)?.value).toBe('06 12 34 56 78');
    expect(matchFieldFromMemory({ kind: 'text', inputType: 'tel', label: 'téléphone (mobile)' }, mem, ctx)?.value).toBe('06 12 34 56 78');
    expect(matchFieldFromMemory({ kind: 'text', inputType: 'tel', label: 'quel est votre numéro de téléphone ?' }, mem, ctx)?.value).toBe('06 12 34 56 78');
    expect(matchFieldFromMemory({ kind: 'text', inputType: 'email', label: 'confirmer votre email' }, mem, ctx)?.value).toBe('louis@ecole.fr');
    expect(matchFieldFromMemory({ kind: 'text', inputType: 'email', label: 'confirm email' }, mem, ctx)?.value).toBe('louis@ecole.fr');
    expect(matchFieldFromMemory({ kind: 'text', inputType: 'email', label: 'confirmez votre adresse e-mail' }, mem, ctx)?.value).toBe('louis@ecole.fr');
    expect(matchFieldFromMemory({ kind: 'text', inputType: 'email', label: 'what is your email?' }, mem, ctx)?.value).toBe('louis@ecole.fr');
    expect(matchFieldFromMemory({ kind: 'text', inputType: 'text', label: 'your full name (as on passport)' }, mem, ctx)?.value).toBe('Louis Camara');

    // Must still return nothing
    for (const label of [
      'ville de naissance',
      'ville souhaitée',
      'email professionnel',
      "nom de l'entreprise",
      'nom du père',
      'email de mon tuteur',
      'pseudo',
      'title',
    ]) {
      expect(matchFieldFromMemory({ kind: 'text', label }, mem, ctx), label).toBeNull();
    }
  });
});

describe('part a: page title with organization words & common full-name/city labels', () => {
  it('part a.1: organization words in h1/section allow all 5 fields when a sibling first-name or full-name field exists, while keeping real wrong sections blocked', () => {
    let mem = emptyMemoryStore();
    mem = upsertMemoryAnswer(mem, { label: 'first name', value: 'Louis', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'last name', value: 'Camara', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'email', value: 'louis@ecole.fr', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'phone', value: '06 12 34 56 78', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'city', value: 'Lille', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'address', value: '12 rue nationale', personScope: 'self' });

    const makeFiveFieldForm = (section: string): DomSnapshot => ({
      snapshotId: `snap-${section}`,
      url: 'https://apply.example.fr/form',
      title: section,
      viewport: { width: 1280, height: 800 },
      truncated: false,
      fields: [
        { index: 1, kind: 'text', inputType: 'text', label: 'prénom', section, rect: { x: 0, y: 0, w: 200, h: 30 } },
        { index: 2, kind: 'text', inputType: 'text', label: 'nom', section, rect: { x: 0, y: 40, w: 200, h: 30 } },
        { index: 3, kind: 'text', inputType: 'email', label: 'email', section, rect: { x: 0, y: 80, w: 200, h: 30 } },
        { index: 4, kind: 'text', inputType: 'tel', label: 'téléphone', section, rect: { x: 0, y: 120, w: 200, h: 30 } },
        { index: 5, kind: 'text', inputType: 'text', label: 'ville', section, rect: { x: 0, y: 160, w: 200, h: 30 } },
      ],
    });

    for (const title of [
      'rejoins notre entreprise',
      'apply to our company',
      "candidature - école d'ingénieurs junia",
      'student application - university of lille',
    ]) {
      const plan = buildMemoryPlan(makeFiveFieldForm(title), mem, {
        topLevelDomain: 'example.fr',
        allowMemory: true,
      });
      expect(plan.readyCount, title).toBe(5);
      expect(plan.plan?.actions.map((a) => a.value), title).toEqual([
        'Louis',
        'Camara',
        'louis@ecole.fr',
        '06 12 34 56 78',
        'Lille',
      ]);
    }

    // Must STAY blocked: `nom` and `ville` under `votre entreprise` with NO first name field
    const companyOnly: DomSnapshot = {
      snapshotId: 'snap-co',
      url: 'https://apply.example.fr/co',
      title: 'votre entreprise',
      viewport: { width: 1280, height: 800 },
      truncated: false,
      fields: [
        { index: 1, kind: 'text', inputType: 'text', label: 'nom', section: 'votre entreprise', rect: { x: 0, y: 0, w: 200, h: 30 } },
        { index: 2, kind: 'text', inputType: 'text', label: 'ville', section: 'votre entreprise', rect: { x: 0, y: 40, w: 200, h: 30 } },
      ],
    };
    expect(buildMemoryPlan(companyOnly, mem, { topLevelDomain: 'example.fr', allowMemory: true }).readyCount).toBe(0);

    // Must STAY blocked even WITH a first name field: établissement (for ville), lieu de naissance, adresse de facturation, garant, contact d'urgence
    const etabForm: DomSnapshot = {
      snapshotId: 'snap-etab',
      url: 'https://apply.example.fr/etab',
      title: 'établissement',
      viewport: { width: 1280, height: 800 },
      truncated: false,
      fields: [
        { index: 1, kind: 'text', inputType: 'text', label: 'ville', section: 'établissement', rect: { x: 0, y: 0, w: 200, h: 30 } },
      ],
    };
    expect(buildMemoryPlan(etabForm, mem, { topLevelDomain: 'example.fr', allowMemory: true }).readyCount).toBe(0);

    for (const blockedSection of [
      'lieu de naissance',
      'adresse de facturation',
      'garant',
      "contact d'urgence",
    ]) {
      const blockedPlan = buildMemoryPlan(makeFiveFieldForm(blockedSection), mem, {
        topLevelDomain: 'example.fr',
        allowMemory: true,
      });
      expect(blockedPlan.readyCount, blockedSection).toBe(0);
    }
  });

  it('part a.2: recognizes common full-name and city label variants', () => {
    let mem = emptyMemoryStore();
    mem = upsertMemoryAnswer(mem, { label: 'first name', value: 'Louis', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'last name', value: 'Camara', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'city', value: 'Lille', personScope: 'self' });
    const ctx = { topLevelDomain: 'example.fr', allowMemory: true };

    for (const label of ['nom / prénom', 'nom prénom', 'nom & prénom', 'nom, prénom']) {
      expect(matchFieldFromMemory({ kind: 'text', inputType: 'text', label }, mem, ctx)?.value, label).toBe(
        'Camara Louis',
      );
    }
    for (const label of [
      'prénom / nom',
      'prénom nom',
      'prénom & nom',
      'first and last name',
      'first & last name',
    ]) {
      expect(matchFieldFromMemory({ kind: 'text', inputType: 'text', label }, mem, ctx)?.value, label).toBe(
        'Louis Camara',
      );
    }
    for (const label of ['ville de résidence', 'ville / commune']) {
      expect(matchFieldFromMemory({ kind: 'text', inputType: 'text', label }, mem, ctx)?.value, label).toBe(
        'Lille',
      );
    }
  });
});

describe('stage 2 part b: remember candidates, pending session storage & real background outline', () => {
  it('offers unknown typed values, skips unchanged cat/ai fills, proposes edited ones, and never saves without yes', () => {
    let mem = emptyMemoryStore();
    mem = upsertMemoryAnswer(mem, { label: 'email', value: 'louis@ecole.fr', personScope: 'self', now: 100 });
    const snapshotBefore = JSON.stringify(mem);

    const candidates = buildRememberCandidates(
      [
        // unchanged cat-filled field -> skipped
        {
          kind: 'text',
          inputType: 'email',
          label: 'email',
          value: 'louis@ecole.fr',
          initialAutoFilledValue: 'louis@ecole.fr',
        },
        // edited cat-filled field -> proposed as conflict
        {
          kind: 'text',
          inputType: 'email',
          label: 'courriel',
          value: 'louis.pro@ecole.fr',
          initialAutoFilledValue: 'louis@ecole.fr',
        },
        // unchanged AI-filled field -> skipped
        {
          kind: 'textarea',
          label: 'why do you want to join us?',
          value: 'ai generated answer text',
          initialAutoFilledValue: 'ai generated answer text',
        },
        // edited AI-filled field -> proposed in user's own words
        {
          kind: 'textarea',
          label: 'tell us about yourself',
          value: 'i built three side projects in typescript.',
          initialAutoFilledValue: 'generic ai draft',
        },
        // brand-new typed value -> proposed checked by default
        {
          kind: 'text',
          inputType: 'text',
          label: 'preferred start date',
          value: 'september 2027',
        },
        // 1-char value -> ignored
        {
          kind: 'text',
          inputType: 'text',
          label: 'middle initial',
          value: 'l',
        },
        // other-person field (guarantor) -> proposed UNCHECKED under its own key
        {
          kind: 'text',
          inputType: 'tel',
          label: 'téléphone du garant',
          value: '06 99 88 77 66',
        },
      ],
      mem,
      { topLevelDomain: 'https://jobs.acme.fr/apply', allowMemory: true, allowRemember: true },
    );

    // Pure helper never mutates MemoryStore
    expect(JSON.stringify(mem)).toBe(snapshotBefore);

    expect(candidates.map((c) => c.questionKey)).toEqual([
      'self:email',
      'self:tell us about yourself',
      'self:preferred start date',
      'guarantor:phone',
    ]);

    const emailConflict = candidates[0]!;
    expect(emailConflict.isConflict).toBe(true);
    expect(emailConflict.mode).toBe('add');
    expect(emailConflict.existingValue).toBe('louis@ecole.fr');
    expect(emailConflict.checked).toBe(true);
    expect(emailConflict.sourceDomain).toBe('jobs.acme.fr');

    const editedAi = candidates[1]!;
    expect(editedAi.value).toBe('i built three side projects in typescript.');
    expect(editedAi.checked).toBe(true);

    const guarantor = candidates[3]!;
    expect(guarantor.personScope).toBe('guarantor');
    expect(guarantor.checked).toBe(false);
    expect(guarantor.questionKey).toBe('guarantor:phone');
  });

  it('rejects secrets, sensitive fields, blocked/quiz/email pages, and ignoredSites from remember bubble', () => {
    let mem = emptyMemoryStore();
    mem = ignoreSiteForRemember(mem, 'noisy.example.com');

    const secretInputs = [
      { kind: 'text' as const, inputType: 'text', label: 'note', value: 'sk-ant-1234567890abcdef' },
      { kind: 'text' as const, inputType: 'text', label: 'card ref', value: '4532 0151 1283 0366' },
      { kind: 'text' as const, inputType: 'text', label: 'token', value: 'Bearer abcdefghijklmnop' },
      { kind: 'text' as const, inputType: 'password', label: 'secret', value: 'hunter2222' },
      { kind: 'text' as const, inputType: 'text', label: 'one time code', value: '482913' },
      { kind: 'text' as const, inputType: 'text', label: 'safe note', value: 'hello world' },
    ];

    const allowed = buildRememberCandidates(secretInputs, mem, {
      topLevelDomain: 'acme.fr',
      allowMemory: true,
      allowRemember: true,
      hasPersonFieldInForm: true,
    });
    expect(allowed.map((c) => c.value)).toEqual(['hello world']);

    // ignored site -> empty
    expect(
      buildRememberCandidates(secretInputs, mem, {
        topLevelDomain: 'https://www.noisy.example.com/form',
        allowMemory: true,
        allowRemember: true,
        hasPersonFieldInForm: true,
      }),
    ).toEqual([]);

    // blocked / quiz / email / autofill-off -> empty
    expect(
      buildRememberCandidates(secretInputs, mem, {
        topLevelDomain: 'acme.fr',
        allowMemory: true,
        allowRemember: false,
        hasPersonFieldInForm: true,
      }),
    ).toEqual([]);
  });

  it('merges cross-origin iframe candidates under top-level domain and clears session pending state on tab close', async () => {
    const sessionData = new Map<string, unknown>();
    const localData = new Map<string, unknown>([
      ['consent', { version: 1, date: '2026-12-27T00:00:00.000Z' }],
    ]);
    const prevChrome = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        session: {
          async get(key: string) {
            return sessionData.has(key) ? { [key]: sessionData.get(key) } : {};
          },
          async set(items: Record<string, unknown>) {
            for (const [k, v] of Object.entries(items)) sessionData.set(k, v);
          },
          async remove(key: string) {
            sessionData.delete(key);
          },
        },
        local: {
          async get(key: string) {
            return localData.has(key) ? { [key]: localData.get(key) } : {};
          },
          async set(items: Record<string, unknown>) {
            for (const [k, v] of Object.entries(items)) localData.set(k, v);
          },
        },
      },
    };
    try {
      const mem = emptyMemoryStore();
      const first = buildRememberCandidates(
        [{ kind: 'text', inputType: 'text', label: 'nickname', value: 'lou' }],
        mem,
        { topLevelDomain: 'https://jobs.example.fr/role/1', allowMemory: true, allowRemember: true, hasPersonFieldInForm: true },
      );
      const second = buildRememberCandidates(
        [{ kind: 'text', inputType: 'text', label: 'availability', value: 'june 2027' }],
        mem,
        { topLevelDomain: 'https://jobs.example.fr/role/1', allowMemory: true, allowRemember: true, hasPersonFieldInForm: true },
      );
      const merged1 = mergePendingRemember(null, first, 'jobs.example.fr', 10);
      const merged2 = mergePendingRemember(merged1, second, 'jobs.example.fr', 20);
      await savePendingRemember(7, merged2);

      // Nothing written to local storage memory (user has not said yes)
      expect(localData.has('memory')).toBe(false);
      expect(localData.size).toBe(1);
      expect(sessionData.has(pendingRememberSessionKey(7))).toBe(true);
      const loaded = await loadPendingRemember(7);
      expect(loaded?.items).toHaveLength(2);
      expect(loaded?.topDomain).toBe('jobs.example.fr');

      // Simulated tab close discards waiting answers
      await clearPendingRemember(7);
      expect(await loadPendingRemember(7)).toBeNull();
      expect(localData.has('memory')).toBe(false);
      expect(localData.size).toBe(1);
    } finally {
      (globalThis as { chrome?: unknown }).chrome = prevChrome;
    }
  });

  it('override #5: keeps a light outline on the black cat for dark, transparent, or unknown backgrounds', () => {
    expect(needsLightCatOutline(['rgb(0, 0, 0)'])).toBe(true);
    expect(needsLightCatOutline(['rgba(0, 0, 0, 0)', 'rgb(18, 18, 22)'])).toBe(true);
    expect(needsLightCatOutline(['transparent', 'rgba(0, 0, 0, 0)'])).toBe(true);
    expect(needsLightCatOutline([])).toBe(true);
    expect(needsLightCatOutline(['rgb(255, 255, 255)'])).toBe(false);
    expect(needsLightCatOutline(['rgba(0, 0, 0, 0)', 'rgb(250, 250, 252)'])).toBe(false);
  });

  it('override #3: merges synchronous local memory fills before AI redaction with zero delay', () => {
    const mem = upsertMemoryAnswer(emptyMemoryStore(), {
      label: 'phone',
      value: '06 12 34 56 78',
      personScope: 'self',
    });
    // Suppose chrome.storage.session has not received the async message yet,
    // while content script returned the synchronous local fill record.
    const mergedFilled = mergeTabFilledValues(emptyTabFilledValues(), {
      memory: [{ value: '06 12 34 56 78', category: 'phone' }],
    });
    const snap: DomSnapshot = {
      snapshotId: 'snap-race',
      url: 'https://apply.example.fr/form',
      title: 'apply',
      viewport: { width: 1280, height: 800 },
      truncated: false,
      pageText: 'Stage à Lille. Contact: 06 12 34 56 78.',
      fields: [
        { index: 1, kind: 'text', inputType: 'tel', label: 'téléphone', value: '06 12 34 56 78', rect: { x: 0, y: 0, w: 200, h: 30 } },
        { index: 2, kind: 'textarea', label: 'why us', value: '', rect: { x: 0, y: 40, w: 200, h: 60 } },
      ],
    };
    const redacted = redactSnapshotForAi(snap, mem, mergedFilled);
    expect(redacted.fields[0]?.value).toBe('');
    expect(redacted.pageText).not.toContain('06 12 34 56 78');
    expect(redacted.pageText).toContain('Lille');
  });

  it('overrides #1, #2, #4: single key owner, natural Tab on short answers, and push-only post-submit bubble', () => {
    const overlaySrc = readFileSync(new URL('../src/content/overlay.ts', import.meta.url), 'utf8');
    const catCtrlSrc = readFileSync(new URL('../src/content/cat-controller.ts', import.meta.url), 'utf8');
    const bgSrc = readFileSync(new URL('../src/background/index.ts', import.meta.url), 'utf8');

    // Override #1: cat-controller does NOT install its own keydown handler; overlay.ts is the single owner.
    expect(catCtrlSrc).not.toContain("addEventListener('keydown'");
    expect(catCtrlSrc).toContain('hasActiveSuggestions()');
    expect(overlaySrc.match(/addEventListener\('keydown'/g)?.length ?? 0).toBe(1);
    expect(overlaySrc).toContain('if (activePlan !== null || confirmingWave) return;');

    // Override #2: short answers do NOT call preventDefault on Tab; only long answers (>100 chars) do.
    expect(overlaySrc).toMatch(/if \(isLong\) \{\s*event\.preventDefault\(\);/);

    // Override #4: content script never queries pending remember state on page load; background pushes only if submitted & unshown.
    expect(catCtrlSrc).not.toContain('loadPendingRemember');
    expect(catCtrlSrc).not.toContain('pending-remember');
    expect(bgSrc).toContain('transitionPendingRemember');
  });
});

describe('4d-corrections: points 1 to 4', () => {
  it('point 1: cat single-field lookup and fill button give the exact same answer on every part a example (including prénom)', () => {
    let mem = emptyMemoryStore();
    mem = upsertMemoryAnswer(mem, { label: 'first name', value: 'Louis', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'last name', value: 'Camara', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'email', value: 'louis@ecole.fr', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'phone', value: '06 12 34 56 78', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'city', value: 'Lille', personScope: 'self' });

    const makeFields = (section: string) => [
      { index: 1, kind: 'text' as const, inputType: 'text', label: 'prénom', section, rect: { x: 0, y: 0, w: 200, h: 30 } },
      { index: 2, kind: 'text' as const, inputType: 'text', label: 'nom', section, rect: { x: 0, y: 40, w: 200, h: 30 } },
      { index: 3, kind: 'text' as const, inputType: 'email', label: 'email', section, rect: { x: 0, y: 80, w: 200, h: 30 } },
      { index: 4, kind: 'text' as const, inputType: 'tel', label: 'téléphone', section, rect: { x: 0, y: 120, w: 200, h: 30 } },
      { index: 5, kind: 'text' as const, inputType: 'text', label: 'ville', section, rect: { x: 0, y: 160, w: 200, h: 30 } },
    ];

    const sections = [
      'rejoins notre entreprise',
      'apply to our company',
      "candidature - école d'ingénieurs junia",
      'student application - university of lille',
      'lieu de naissance',
      'adresse de facturation',
      'garant',
      "contact d'urgence",
    ];

    for (const section of sections) {
      const fields = makeFields(section);
      const plan = buildMemoryPlan(
        {
          snapshotId: 's',
          url: 'https://apply.example.fr',
          title: section,
          viewport: { width: 1280, height: 800 },
          truncated: false,
          fields,
        },
        mem,
        { topLevelDomain: 'example.fr', allowMemory: true },
      );
      const fillByIndex = new Map((plan.plan?.actions ?? []).map((a) => [a.index, a.value]));

      for (const field of fields) {
        const ctx = computeFormMatchContext(field, fields);
        const catMatch = matchFieldFromMemory(field, mem, {
          topLevelDomain: 'example.fr',
          allowMemory: true,
          ...ctx,
        });
        expect(catMatch?.value, `${section} / ${field.label}`).toBe(fillByIndex.get(field.index));
      }
    }

    // Company without first name stays blocked for both cat and fill.
    const coFields = [
      { index: 1, kind: 'text' as const, inputType: 'text', label: 'nom', section: 'votre entreprise', rect: { x: 0, y: 0, w: 200, h: 30 } },
      { index: 2, kind: 'text' as const, inputType: 'text', label: 'ville', section: 'votre entreprise', rect: { x: 0, y: 40, w: 200, h: 30 } },
    ];
    for (const field of coFields) {
      const ctx = computeFormMatchContext(field, coFields);
      expect(matchFieldFromMemory(field, mem, { topLevelDomain: 'example.fr', allowMemory: true, ...ctx })).toBeNull();
    }
  });

  it('point 2: remember bubble requires a known person field (not email alone) and blocks search, comment, message, promo, username, captcha, quantity', () => {
    const mem = emptyMemoryStore();

    // Non-application page with the 6 exact fields reported by the user -> 0 candidates!
    expect(
      buildRememberCandidates(
        [
          { kind: 'textarea', label: 'rechercher', value: 'meilleur ramen lille' },
          { kind: 'text', inputType: 'text', label: 'search products', value: 'chaussures 45' },
          { kind: 'textarea', label: 'write a comment', value: 'trop bien cette video' },
          { kind: 'textarea', label: 'message', value: 'salut ça va toi' },
          { kind: 'text', inputType: 'text', label: 'code promo', value: 'NOEL20' },
          { kind: 'text', inputType: 'text', label: 'username', value: 'tilou' },
        ],
        mem,
        { topLevelDomain: 'shop.fr', allowMemory: true, allowRemember: true },
      ),
    ).toEqual([]);

    // Email alone is NOT enough (newsletters / sign-up forms).
    expect(
      buildRememberCandidates(
        [
          { kind: 'text', inputType: 'email', label: 'email', value: 'louis@ecole.fr' },
          { kind: 'text', inputType: 'text', label: 'favorite topic', value: 'typescript' },
        ],
        mem,
        { topLevelDomain: 'news.fr', allowMemory: true, allowRemember: true, hasPersonFieldInForm: false },
      ),
    ).toEqual([]);

    // Application form WITH a known person field -> keeps motivation / school / stack, STILL blocks noisy fields!
    const offered = buildRememberCandidates(
      [
        { kind: 'textarea', label: 'why do you want to join us?', value: 'i build fast browser extensions.' },
        { kind: 'text', inputType: 'text', label: 'école actuelle', value: 'junia lille' },
        { kind: 'text', inputType: 'text', label: 'favorite stack', value: 'typescript' },
        { kind: 'textarea', label: 'rechercher', value: 'meilleur ramen lille' },
        { kind: 'text', inputType: 'text', label: 'search products', value: 'chaussures 45' },
        { kind: 'textarea', label: 'write a comment', value: 'trop bien cette video' },
        { kind: 'textarea', label: 'message', value: 'salut ça va toi' },
        { kind: 'text', inputType: 'text', label: 'code promo', value: 'NOEL20' },
        { kind: 'text', inputType: 'text', label: 'gift code', value: 'GIFT99' },
        { kind: 'text', inputType: 'text', label: 'username', value: 'tilou' },
        { kind: 'text', inputType: 'text', label: 'captcha', value: 'ab12cd' },
        { kind: 'text', inputType: 'text', label: 'quantité', value: '12' },
      ],
      mem,
      { topLevelDomain: 'jobs.fr', allowMemory: true, allowRemember: true, hasPersonFieldInForm: true },
    );
    expect(offered.map((c) => c.displayLabel)).toEqual([
      'why do you want to join us?',
      'école actuelle',
      'favorite stack',
    ]);

    // The cat itself STILL comes out for already-saved answers even without an application form.
    const saved = upsertMemoryAnswer(mem, { label: 'email', value: 'louis@ecole.fr', personScope: 'self' });
    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'email', label: 'email', value: '' },
        saved,
        { topLevelDomain: 'news.fr', allowMemory: true },
      )?.value,
    ).toBe('louis@ecole.fr');
  });

  it('point 3: form with a card field disables cat, grey text, fill plan, and bubble on the whole form (even email)', () => {
    const mem = upsertMemoryAnswer(emptyMemoryStore(), {
      label: 'email',
      value: 'louis@ecole.fr',
      personScope: 'self',
    });

    expect(isCardLikeField({ autocomplete: 'cc-number', label: 'card' })).toBe(true);
    expect(isCardLikeField({ label: 'card number' })).toBe(true);
    expect(isCardLikeField({ label: 'numéro de carte bancaire' })).toBe(true);
    expect(isCardLikeField({ label: 'cvv' })).toBe(true);
    expect(isCardLikeField({ label: 'email' })).toBe(false);
    expect(isCardLikeField({ label: "numéro de carte d'identité" })).toBe(false);

    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'email', label: 'email', value: '' },
        mem,
        { topLevelDomain: 'pay.fr', allowMemory: true, hasCardFieldInForm: true },
      ),
    ).toBeNull();

    expect(
      buildRememberCandidates(
        [
          { kind: 'text', inputType: 'email', label: 'email', value: 'new@ecole.fr' },
          { kind: 'text', inputType: 'text', label: 'phone', value: '06 12 34 56 78' },
        ],
        mem,
        { topLevelDomain: 'pay.fr', allowMemory: true, allowRemember: true, hasCardFieldInForm: true, hasPersonFieldInForm: true },
      ),
    ).toEqual([]);
  });

  it('point 4: handles both submit->loading and loading->submit orders safely, and deletes on simple reload', () => {
    const initial = {
      topDomain: 'jobs.fr',
      items: [
        {
          questionKey: 'self:favorite stack',
          displayLabel: 'favorite stack',
          personScope: 'self' as const,
          value: 'typescript',
          checked: true,
          isConflict: false,
          mode: 'add' as const,
        },
      ],
      submitted: false,
      shownAfterSubmit: false,
      updatedAt: 100,
    };

    // Order A: submit -> loading -> complete
    const a1 = transitionPendingRemember(initial, 'submit', 110);
    expect(a1.action).toBe('none');
    expect(a1.nextState?.submitted).toBe(true);
    const a2 = transitionPendingRemember(a1.nextState, 'loading', 120);
    expect(a2.action).toBe('none');
    expect(a2.nextState).not.toBeNull();
    const a3 = transitionPendingRemember(a2.nextState, 'complete', 150);
    expect(a3.action).toBe('show-bubble');
    expect(a3.nextState?.shownAfterSubmit).toBe(true);
    // Next navigation after it was already shown clears it
    const a4 = transitionPendingRemember(a3.nextState, 'loading', 300);
    expect(a4.action).toBe('clear');
    expect(a4.nextState).toBeNull();

    // Order B: loading arrives FIRST -> submit arrives right after -> complete
    const b1 = transitionPendingRemember(initial, 'loading', 110);
    expect(b1.action).toBe('none');
    expect(b1.nextState?.loadingAt).toBe(110);
    const b2 = transitionPendingRemember(b1.nextState, 'submit', 125);
    expect(b2.action).toBe('none');
    expect(b2.nextState?.submitted).toBe(true);
    const b3 = transitionPendingRemember(b2.nextState, 'complete', 150);
    expect(b3.action).toBe('show-bubble');
    expect(b3.nextState?.shownAfterSubmit).toBe(true);

    // Order C: loading -> complete -> submit arrives slightly after complete
    const c1 = transitionPendingRemember(initial, 'loading', 110);
    const c2 = transitionPendingRemember(c1.nextState, 'complete', 130);
    expect(c2.action).toBe('wait-grace');
    const c3 = transitionPendingRemember(c2.nextState, 'submit', 145);
    expect(c3.action).toBe('show-bubble');
    expect(c3.nextState?.shownAfterSubmit).toBe(true);

    // Simple reload: loading -> complete -> grace expires with NO submit -> deleted!
    const r1 = transitionPendingRemember(initial, 'loading', 110);
    const r2 = transitionPendingRemember(r1.nextState, 'complete', 130);
    expect(r2.action).toBe('wait-grace');
    const r3 = transitionPendingRemember(r2.nextState, 'grace-expired', 600);
    expect(r3.action).toBe('clear');
    expect(r3.nextState).toBeNull();
  });
});

describe('4e-retouches: points 1 and 2', () => {
  it('point 1: prénom under "rejoins notre entreprise" counts as a known person field so the bubble appears for école actuelle', () => {
    const fields = [
      { kind: 'text' as const, inputType: 'text', label: 'prénom', section: 'rejoins notre entreprise', value: 'Louis' },
      { kind: 'text' as const, inputType: 'text', label: 'nom', section: 'rejoins notre entreprise', value: 'Camara' },
      { kind: 'text' as const, inputType: 'email', label: 'email', section: 'rejoins notre entreprise', value: 'louis@ecole.fr' },
      { kind: 'text' as const, inputType: 'tel', label: 'téléphone', section: 'rejoins notre entreprise', value: '06 12 34 56 78' },
      { kind: 'text' as const, inputType: 'text', label: 'ville', section: 'rejoins notre entreprise', value: 'Lille' },
      { kind: 'text' as const, inputType: 'text', label: 'école actuelle', section: 'rejoins notre entreprise', value: 'Junia Lille' },
    ];
    expect(hasKnownPersonField(fields)).toBe(true);

    const candidates = buildRememberCandidates(fields, emptyMemoryStore(), {
      topLevelDomain: 'acme.fr',
      allowMemory: true,
      allowRemember: true,
      pageTitle: 'rejoins notre entreprise',
    });
    expect(candidates.some((c) => c.displayLabel === 'école actuelle')).toBe(true);
  });

  it('point 2: multi-step application titles enable the bubble without a name field, while blocking newsletter emails and noisy fields', () => {
    const mem = emptyMemoryStore();

    for (const title of [
      'candidature',
      'candidature : étape 2 sur 3',
      'candidater en ligne',
      'postuler à cette offre',
      'admission',
      'admissions',
      'admission master',
      'admissions 2027',
      'job application',
      'internship application',
      'internship application - step 2',
      'student application',
      'application form',
      'apply for',
      'apply for this role',
      'apply to',
      'apply to acme',
      'demande de stage',
      "dossier d'inscription",
      'dossier d’inscription',
    ]) {
      expect(isApplicationTitle(title), title).toBe(true);
    }

    // Single common words alone are NOT enough anymore, and blocked words always lose.
    for (const title of [
      'stage',
      'stage développeur web',
      'alternance',
      'alternance data',
      'internship',
      'internship program',
      'inscription',
      'inscription école',
      'apply',
      'apply now',
      'apply filters',
      'mon stage chez x, votre avis ?',
      'inscription à la newsletter',
      'stagelight audio',
      'reapply css guide',
      'rechercher un stage',
      'checkout payment',
      'login candidature',
      'candidature payment',
    ]) {
      expect(isApplicationTitle(title), title).toBe(false);
    }

    // Multi-title check: if either page title OR heading says newsletter, login, search or payment, answer is no.
    expect(isApplicationTitle('candidature', 'inscription à la newsletter')).toBe(false);
    expect(isApplicationTitle('search jobs', 'candidature')).toBe(false);
    expect(isApplicationTitle('job application', 'login')).toBe(false);
    expect(isApplicationTitle('job application', 'payment')).toBe(false);
    expect(isApplicationTitle('inscription', 'inscription à la newsletter')).toBe(false);

    // Part 1.a table rows must produce zero remember candidates.
    expect(
      buildRememberCandidates(
        [
          { kind: 'text', inputType: 'email', label: 'email', section: 'inscription à la newsletter', value: 'louis@ecole.fr' },
          { kind: 'text', inputType: 'text', label: "centre d'intérêt", section: 'inscription à la newsletter', value: 'ia' },
        ],
        mem,
        {
          topLevelDomain: 'blog.fr',
          allowMemory: true,
          allowRemember: true,
          pageTitle: 'inscription',
          formTitle: 'inscription à la newsletter',
          hasPersonFieldInForm: false,
        },
      ),
    ).toEqual([]);

    expect(
      buildRememberCandidates(
        [
          { kind: 'text', inputType: 'text', label: 'max price', section: 'apply filters', value: '200 euros' },
        ],
        mem,
        {
          topLevelDomain: 'shop.fr',
          allowMemory: true,
          allowRemember: true,
          formTitle: 'apply filters',
          hasPersonFieldInForm: false,
        },
      ),
    ).toEqual([]);

    expect(
      buildRememberCandidates(
        [
          { kind: 'text', inputType: 'text', label: 'subject', section: 'mon stage chez x, votre avis ?', value: 'mon retour' },
          { kind: 'textarea', label: 'reply', section: 'mon stage chez x, votre avis ?', value: 'c était sympa' },
        ],
        mem,
        {
          topLevelDomain: 'forum.fr',
          allowMemory: true,
          allowRemember: true,
          pageTitle: 'mon stage chez x, votre avis ?',
          formTitle: 'mon stage chez x, votre avis ?',
          hasPersonFieldInForm: false,
        },
      ),
    ).toEqual([]);

    // If pageTitle says yes ('candidature') and heading/section says newsletter/login/search/payment, still empty.
    expect(
      buildRememberCandidates(
        [
          { kind: 'text', inputType: 'text', label: 'école actuelle', section: 'inscription à la newsletter', value: 'Junia Lille' },
        ],
        mem,
        {
          topLevelDomain: 'site.fr',
          allowMemory: true,
          allowRemember: true,
          pageTitle: 'candidature',
          formTitle: 'inscription à la newsletter',
          hasPersonFieldInForm: false,
        },
      ),
    ).toEqual([]);

    // Multi-step page with NO name/phone/city -> still offers school & long motivation!
    const step2 = buildRememberCandidates(
      [
        { kind: 'text', inputType: 'text', label: 'école actuelle', value: 'Junia Lille' },
        {
          kind: 'textarea',
          label: 'pourquoi voulez-vous nous rejoindre ?',
          value: 'je veux rejoindre votre équipe pour construire des outils utiles aux étudiants.',
        },
        // Still never offered even on an application page:
        { kind: 'text', inputType: 'text', label: 'code promo', value: 'NOEL20' },
        { kind: 'text', inputType: 'text', label: 'search', value: 'ramen' },
      ],
      mem,
      {
        topLevelDomain: 'jobs.fr',
        allowMemory: true,
        allowRemember: true,
        pageTitle: 'candidature : étape 2 sur 3',
        hasPersonFieldInForm: false,
      },
    );
    expect(step2.map((c) => c.displayLabel)).toEqual([
      'école actuelle',
      'pourquoi voulez-vous nous rejoindre ?',
    ]);

    // English multi-step without a name field also still works.
    const enStep2 = buildRememberCandidates(
      [
        { kind: 'text', inputType: 'text', label: 'university', value: 'Junia Lille' },
        { kind: 'textarea', label: 'motivation', value: 'i want to build helpful tools for students.' },
      ],
      mem,
      {
        topLevelDomain: 'jobs.com',
        allowMemory: true,
        allowRemember: true,
        pageTitle: 'internship application - step 2',
        hasPersonFieldInForm: false,
      },
    );
    expect(enStep2.map((c) => c.displayLabel)).toEqual(['university', 'motivation']);

    // "inscription à la newsletter" with only an email stays silent!
    const newsletter = buildRememberCandidates(
      [{ kind: 'text', inputType: 'email', label: 'email', value: 'louis@ecole.fr' }],
      mem,
      {
        topLevelDomain: 'blog.fr',
        allowMemory: true,
        allowRemember: true,
        pageTitle: 'inscription à la newsletter',
        hasPersonFieldInForm: false,
      },
    );
    expect(newsletter).toEqual([]);
  });
});
