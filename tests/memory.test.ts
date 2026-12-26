import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { prepareChatFollowUp } from '~/app/tabs/shared';
import type { DomSnapshot } from '~/shared/autofill';
import {
  buildMemoryPlan,
  clearTabFilledValues,
  deleteMemoryAnswer,
  emptyMemoryStore,
  filledValuesSessionKey,
  isFieldVisiblyFillable,
  isLongAnswer,
  loadMemory,
  loadTabFilledValues,
  matchFieldFromMemory,
  MEMORY_KEY,
  OLD_SITE_CACHE_KEY,
  recordTabFilledValues,
  redactSnapshotForAi,
  runOneTimeLegacyUpgrade,
  setSitePreferredAnswer,
  splitLegacyProfile,
  stripMemoryMatchedFields,
  topLevelDomain,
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
