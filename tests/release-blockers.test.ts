import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { prepareChatFollowUp } from '~/app/tabs/shared';
import {
  isSensitiveField,
  summarizeAutofillResult,
  type DomSnapshot,
} from '~/shared/autofill';
import { mergeFrameSnapshots } from '~/shared/frame-merge';
import { t, UI_LANGUAGES } from '~/shared/i18n';
import {
  buildMemoryPlan,
  buildRememberCandidates,
  coerceMemoryStore,
  detectPersonScope,
  emptyMemoryStore,
  emptyTabFilledValues,
  isCardLikeField,
  looksLikeSensitiveValue,
  matchFieldFromMemory,
  MEMORY_KEY,
  redactSnapshotForAi,
  runOneTimeLegacyUpgrade,
  stripMemoryMatchedFields,
  upsertMemoryAnswer,
} from '~/shared/memory';
import { textPart } from '~/shared/types';

function makeValidFrenchRib(bank: string, branch: string, account: string): string {
  const b = BigInt(bank);
  const g = BigInt(branch);
  const c = BigInt(account);
  const key = 97n - ((89n * b + 15n * g + 3n * c) % 97n);
  return `${bank} ${branch} ${account} ${String(key).padStart(2, '0')}`;
}

function makeValidFrenchNir(base13: string): string {
  const n = BigInt(base13.replace(/2A/i, '19').replace(/2B/i, '18'));
  const key = 97n - (n % 97n);
  return `${base13}${String(key).padStart(2, '0')}`;
}

describe('release blocker 1: bank card form blocking', () => {
  it('never lets student/loyalty/identity cancel strong card signals, only weak ones', () => {
    for (const strong of [
      { autocomplete: 'cc-number', label: 'student card number' },
      { autocomplete: 'cc-csc', label: 'loyalty code' },
      { label: 'CVV (student discount)' },
      { label: 'CVC loyalty' },
      { label: 'CSC identity' },
      { label: 'cryptogramme étudiant' },
      { label: 'credit card student' },
      { label: 'debit card loyalty' },
      { label: 'carte bancaire étudiante' },
      { label: 'carte bleue fidélité' },
      { label: 'carte de crédit étudiante' },
      { label: 'IBAN étudiant' },
    ]) {
      expect(isCardLikeField(strong), JSON.stringify(strong)).toBe(true);
    }

    for (const weakNonCard of [
      { label: 'student card number' },
      { label: 'loyalty card number' },
      { label: "carte d'identité" },
      { label: 'identity card expiry date' },
      { label: 'carte étudiant' },
      { label: 'carte de fidélité' },
    ]) {
      expect(isCardLikeField(weakNonCard), JSON.stringify(weakNonCard)).toBe(false);
    }
  });

  it('propagates hasCardFieldInForm through mergeFrameSnapshots and blocks buildMemoryPlan', () => {
    const topSnap: DomSnapshot = {
      snapshotId: 's-top',
      url: 'https://shop.example.fr/order',
      title: 'Order',
      viewport: { width: 1280, height: 800 },
      truncated: false,
      fields: [
        { index: 1, kind: 'text', inputType: 'text', label: 'first name', value: '', rect: { x: 0, y: 0, w: 100, h: 30 } },
        { index: 2, kind: 'text', inputType: 'email', label: 'email', value: '', rect: { x: 0, y: 40, w: 100, h: 30 } },
      ],
    };
    const subSnap: DomSnapshot = {
      snapshotId: 's-sub',
      url: 'https://pay.example.fr/card',
      title: 'Card',
      viewport: { width: 400, height: 200 },
      truncated: false,
      hasCardFieldInForm: true,
      fields: [],
    };
    const merged = mergeFrameSnapshots(
      [
        { frameId: 0, snapshot: topSnap },
        { frameId: 1, snapshot: subSnap },
      ],
      's-merged',
      'page',
    );
    expect(merged?.snapshot.hasCardFieldInForm).toBe(true);

    let mem = emptyMemoryStore();
    mem = upsertMemoryAnswer(mem, { label: 'first name', value: 'Lea', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'email', value: 'lea@example.com', personScope: 'self' });
    const plan = buildMemoryPlan(merged!.snapshot, mem, { allowMemory: true, topLevelDomain: 'shop.example.fr' });
    expect(plan.readyCount).toBe(0);
    expect(plan.plan).toBeNull();
    expect(plan.hasCardFieldInForm).toBe(true);
  });

  it('has memory.cardBlocked in all 9 languages', () => {
    expect(t('en', 'memory.cardBlocked' as never)).toBe("there is a bank card on this page, so i don't fill it.");
    for (const lang of UI_LANGUAGES) {
      expect(t(lang.id, 'memory.cardBlocked' as never)).not.toBe('memory.cardBlocked');
    }
  });
});

describe('release blocker 2: bank, tax, and identity numbers', () => {
  it('blocks requested EN/FR sensitive labels with and without accents across label/name/id/placeholder', () => {
    const blocked = [
      'RIB',
      'coordonnées bancaires',
      'coordonnees bancaires',
      'numéro de compte',
      'numero de compte bancaire',
      'NIR',
      'INSEE',
      'N° de sécu',
      'n de secu',
      'sécurité sociale',
      'securite sociale',
      'numéro fiscal',
      'numero fiscal',
      'SPI',
      "avis d'imposition",
      'avis dimposition',
      'PIN',
      'code PIN',
      'CVV2',
      'CCV',
      'numéro CB',
      'numero cb',
      'carte de crédit',
      'carte de credit',
      'carte bleue',
      'cardholder',
      'name on card',
      'expiry date',
      'code reçu par SMS',
      'code recu par sms',
      'code de vérification',
      'code de verification',
      'A2F',
      'mdp',
      'passport number',
      'numéro de passeport',
      'numero de passeport',
      "numéro de carte d'identité",
      "numero de carte d'identite",
      'titre de séjour',
      'titre de sejour',
      "driver's license",
    ];
    for (const label of blocked) {
      expect(isSensitiveField({ label }), `label=${label}`).toBe(true);
      expect(isSensitiveField({ name: label }), `name=${label}`).toBe(true);
      expect(isSensitiveField({ id: label }), `id=${label}`).toBe(true);
      expect(isSensitiveField({ placeholder: label }), `placeholder=${label}`).toBe(true);
    }
  });

  it('checks name, id, and placeholder in buildRememberCandidates without treating rib as a card form', () => {
    expect(isCardLikeField({ label: 'rib' })).toBe(false);
    const mem = emptyMemoryStore();
    const cands = buildRememberCandidates(
      [
        { kind: 'text', inputType: 'text', label: 'first name', value: 'Lea' },
        { kind: 'text', inputType: 'text', label: 'rib', value: '30006 00001 12345678901 66' },
        { kind: 'text', inputType: 'text', label: 'champ libre', placeholder: 'mot de passe', value: 'supersecret123' },
        { kind: 'text', inputType: 'text', label: 'votre code', name: 'otp_token', value: '482913' },
        { kind: 'text', inputType: 'text', label: 'identifiant', id: 'numero_fiscal', value: '1234567890123' },
      ],
      mem,
      { allowMemory: true, allowRemember: true, hasPersonFieldInForm: true, topLevelDomain: 'example.fr' },
    );
    expect(cands.map((c) => c.displayLabel)).toEqual(['first name']);
  });

  it('refuses IBAN (mod 97), French RIB (key), French NIR (13+key), US SSN, and Luhn cards even inside text', () => {
    const validRib = makeValidFrenchRib('30006', '00001', '12345678901');
    const validNir = makeValidFrenchNir('1990559123456');

    expect(looksLikeSensitiveValue('FR76 3000 6000 0112 3456 7890 189')).toBe(true);
    expect(looksLikeSensitiveValue('my iban is DE89 3704 0044 0532 0130 00 ok')).toBe(true);
    expect(looksLikeSensitiveValue(`rib: ${validRib} merci`)).toBe(true);
    expect(looksLikeSensitiveValue(`secu ${validNir}`)).toBe(true);
    expect(looksLikeSensitiveValue('ssn is 123-45-6789.')).toBe(true);
    expect(looksLikeSensitiveValue('my card 4532 0151 1283 0366!')).toBe(true);

    // Invalid keys must NOT trigger false positives on arbitrary text/numbers (note: FR76 all-zero happens to be mod97 === 1)
    expect(looksLikeSensitiveValue('FR75 0000 0000 0000 0000 0000 000')).toBe(false);
    expect(looksLikeSensitiveValue('30006 00001 12345678901 00')).toBe(false);
  });

  it('keeps normal values and labels working', () => {
    for (const label of [
      'code postal',
      'zip code',
      'téléphone',
      'numéro étudiant',
      'student id',
      'loyalty number',
      'github',
      'linkedin',
      'date of birth',
      'salary',
    ]) {
      expect(isSensitiveField({ label }), label).toBe(false);
    }
    for (const val of [
      '59000',
      '90210',
      '06 39 98 12 34',
      '+33 6 39 98 12 34',
      '0033639981234',
      '06.39.98.12.34',
      '22014567',
      'STU-88421',
      'LOY-123456',
      'https://github.com/leamartin',
      'https://linkedin.com/in/leamartin',
      '1999-05-12',
      '42000',
    ]) {
      expect(looksLikeSensitiveValue(val), val).toBe(false);
    }
  });

  it('purges newly refused answers from coerceMemoryStore and runOneTimeLegacyUpgrade', async () => {
    const validNir = makeValidFrenchNir('1990559123456');
    const rawMem = {
      entries: {
        'self:rib': {
          questionKey: 'self:rib',
          displayLabel: 'rib',
          personScope: 'self',
          answers: [{ id: 'a1', value: 'not-even-rib-val', updatedAt: 1 }],
        },
        'self:email': {
          questionKey: 'self:email',
          displayLabel: 'email',
          personScope: 'self',
          answers: [
            { id: 'a2', value: 'lea@example.com', updatedAt: 2 },
            { id: 'a3', value: `backup ${validNir}`, updatedAt: 3 },
          ],
        },
      },
      sitePreferences: { 'site.fr': { 'self:rib': 'a1', 'self:email': 'a3' } },
      ignoredSites: [],
    };
    const coerced = coerceMemoryStore(rawMem);
    expect(coerced.entries['self:rib']).toBeUndefined();
    expect(coerced.entries['self:email']?.answers.map((a) => a.id)).toEqual(['a2']);
    expect(coerced.sitePreferences['site.fr']).toBeUndefined();

    const local: Record<string, unknown> = { [MEMORY_KEY]: rawMem };
    const orig = (globalThis as { chrome?: unknown }).chrome;
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            return Object.fromEntries(list.filter((k) => k in local).map((k) => [k, local[k]]));
          }),
          set: vi.fn(async (items: Record<string, unknown>) => Object.assign(local, items)),
          remove: vi.fn(async (key: string) => { delete local[key]; }),
        },
      },
    };
    try {
      await runOneTimeLegacyUpgrade();
      const storedMem = local[MEMORY_KEY] as { entries: Record<string, { answers: { id: string }[] }> };
      expect(storedMem.entries['self:rib']).toBeUndefined();
      expect(storedMem.entries['self:email']?.answers.map((a) => a.id)).toEqual(['a2']);
    } finally {
      (globalThis as { chrome?: unknown }).chrome = orig;
    }
  });
});

describe('release blocker 3: AI redaction and stripMemoryMatchedFields', () => {
  it('strips prénom, nom, email, téléphone under rejoins notre entreprise, keeping only pourquoi nous ?', () => {
    let mem = emptyMemoryStore();
    mem = upsertMemoryAnswer(mem, { label: 'first name', value: 'Lea', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'last name', value: 'Martin', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'email', value: 'lea@example.com', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'phone', value: '06 39 98 12 34', personScope: 'self' });

    const snap: DomSnapshot = {
      snapshotId: 's-org',
      url: 'https://acme.fr/jobs/apply?email=lea@example.com',
      title: 'rejoins notre entreprise - lea@example.com',
      viewport: { width: 1280, height: 800 },
      truncated: false,
      pageText: 'Contact: +33639981234 ou 0033 6 39 98 12 34 ou 06.39.98.12.34 à Lille.',
      fields: [
        { index: 1, kind: 'text', inputType: 'text', section: 'rejoins notre entreprise', label: 'prénom', value: '', rect: { x: 0, y: 0, w: 100, h: 30 } },
        { index: 2, kind: 'text', inputType: 'text', section: 'rejoins notre entreprise', label: 'nom', value: '', rect: { x: 0, y: 40, w: 100, h: 30 } },
        { index: 3, kind: 'text', inputType: 'email', section: 'rejoins notre entreprise', label: 'email', value: '', rect: { x: 0, y: 80, w: 100, h: 30 } },
        { index: 4, kind: 'text', inputType: 'tel', section: 'rejoins notre entreprise', label: 'téléphone', value: '', rect: { x: 0, y: 120, w: 100, h: 30 } },
        { index: 5, kind: 'textarea', section: 'rejoins notre entreprise', label: 'pourquoi nous ?', value: '', rect: { x: 0, y: 160, w: 100, h: 60 } },
      ],
    };

    const stripped = stripMemoryMatchedFields(snap, mem, { allowMemory: true, topLevelDomain: 'acme.fr' });
    expect(stripped.fields.map((f) => f.label)).toEqual(['pourquoi nous ?']);

    const redacted = redactSnapshotForAi(stripped, mem, emptyTabFilledValues());
    expect(redacted.url).not.toContain('lea@example.com');
    expect(redacted.title).not.toContain('lea@example.com');
    expect(redacted.pageText).not.toContain('+33639981234');
    expect(redacted.pageText).not.toContain('0033 6 39 98 12 34');
    expect(redacted.pageText).not.toContain('06.39.98.12.34');
    expect(redacted.pageText).toContain('Lille');
  });

  it('redacts @tab (title, url, text) and snappedText while keeping user typed chat text untouched', async () => {
    let mem = emptyMemoryStore();
    mem = upsertMemoryAnswer(mem, { label: 'email', value: 'lea@example.com', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'phone', value: '06 39 98 12 34', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'address', value: '14 rue Nationale', personScope: 'self' });

    const prepared = await prepareChatFollowUp({
      text: 'mon email perso est lea@example.com aide moi',
      activeShots: [
        {
          id: 'sh1',
          dataUrl: 'data:image/jpeg;base64,AA==',
          base64: 'AA==',
          bytes: 1,
          cropped: true,
          snappedText: 'zone capturee: +33639981234 et 14 rue Nationale',
        },
      ],
      activeTabs: [
        {
          tabId: 2,
          title: 'CV lea@example.com',
          url: 'https://tab2.fr/cv?tel=06.39.98.12.34',
          text: 'Adresse: 14 rue Nationale, Lille. Tel: 0033 6 39 98 12 34',
        },
      ],
      activeFiles: [],
      priorEntries: [],
      shotParts: () => [],
      mode: 'solve',
      activeAutofillScope: 'page',
      settings: { autofillMode: 'suggest', blockedDomains: [], replyLanguage: 'auto', aiNotes: '' },
      memory: mem,
      filledValues: emptyTabFilledValues(),
      latestSnapshot: () => null,
      fetchSnapshot: async () => null,
      lang: 'en',
    });

    const userPrompt = prepared.turns[0]!.parts
      .filter((p) => p.kind === 'text')
      .map((p) => (p.kind === 'text' ? p.text : ''))
      .join('\n');

    expect(userPrompt).toContain('mon email perso est lea@example.com aide moi');
    expect(userPrompt).not.toContain('+33639981234');
    expect(userPrompt).not.toContain('06.39.98.12.34');
    expect(userPrompt).not.toContain('0033 6 39 98 12 34');
    expect(userPrompt).not.toContain('14 rue Nationale');
    expect(userPrompt).not.toContain('CV lea@example.com');
    expect(userPrompt).toContain('Lille');
  });
});

describe('release blocker 4, 5, 6, 7', () => {
  it('removes chrome.debugger/cdp code and wording', () => {
    expect(existsSync('src/background/cdp.ts')).toBe(false);
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    expect(pkg.scripts['build:cdp']).toBeUndefined();
    const summary = summarizeAutofillResult({
      ok: true,
      appliedCount: 0,
      totalCount: 1,
      outcomes: [{ index: 1, op: 'fill', status: 'needs-trusted' }],
    });
    expect(summary.toLowerCase()).not.toContain('cdp');
  });

  it('scopes emergency/associate/org fields away from self while keeping rejoins notre entreprise & votre école actuelle', () => {
    let mem = emptyMemoryStore();
    mem = upsertMemoryAnswer(mem, { label: 'email', value: 'lea@example.com', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'phone', value: '06 39 98 12 34', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'school', value: 'Université de Lille', personScope: 'self' });

    expect(detectPersonScope('téléphone', 'personne à prévenir en cas de problème')).toBe('emergency');
    expect(detectPersonScope('téléphone', 'à prévenir')).toBe('emergency');
    expect(detectPersonScope('phone', 'person to notify')).toBe('emergency');
    expect(detectPersonScope('phone', 'next of kin')).toBe('emergency');
    expect(detectPersonScope('email', 'compte de mon associé')).toBe('other');
    expect(detectPersonScope('email', 'business partner')).toBe('other');
    expect(detectPersonScope('téléphone', 'mairie')).not.toBe('self');
    expect(detectPersonScope('téléphone', 'préfecture')).not.toBe('self');

    for (const [label, section] of [
      ['téléphone', 'personne à prévenir en cas de problème'],
      ['email', 'compte de mon associé'],
      ['téléphone', 'mairie'],
      ['téléphone', 'préfecture'],
      ['email', 'école'],
      ['email', 'entreprise'],
    ]) {
      expect(
        matchFieldFromMemory(
          { kind: 'text', inputType: 'text', label: label!, section: section!, value: '' },
          mem,
          { allowMemory: true, topLevelDomain: 'apply.fr' },
        ),
        `${label} in ${section}`,
      ).toBeNull();
    }

    // Must still work as today:
    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'text', label: 'votre école actuelle', value: '' },
        mem,
        { allowMemory: true, topLevelDomain: 'apply.fr' },
      )?.value,
    ).toBe('Université de Lille');

    expect(
      matchFieldFromMemory(
        { kind: 'text', inputType: 'email', label: 'email', section: 'rejoins notre entreprise', value: '' },
        mem,
        { allowMemory: true, topLevelDomain: 'apply.fr', hasSiblingFirstOrFullNameInSection: true },
      )?.value,
    ).toBe('lea@example.com');
  });

  it('guards get-filled-values, remember-save, updateStyle source, and activeRuns cleanup', () => {
    const bgSrc = readFileSync('src/background/index.ts', 'utf8');
    const getFilledBlock = bgSrc.slice(bgSrc.indexOf("case 'get-filled-values':"), bgSrc.indexOf("case 'set-site-preference':"));
    expect(getFilledBlock).toContain('isAuthorizedPanelSender(sender)');

    const remSaveBlock = bgSrc.slice(bgSrc.indexOf("case 'remember-save':"), bgSrc.indexOf("case 'remember-ignore':"));
    expect(remSaveBlock).toContain('loadShownRemember');

    expect(bgSrc).toContain('abortActiveAutofillRuns');
    expect(bgSrc).toContain('openTabsCache = null');
    expect(bgSrc).toContain('panelAuthCache = null');

    const overlaySrc = readFileSync('src/content/overlay.ts', 'utf8');
    expect(overlaySrc).toContain('setSuggestions(activePlan, style, { source: activeSource })');

    const snapSrc = readFileSync('src/content/snapshot.ts', 'utf8');
    expect(snapSrc).not.toContain('if (out.length >= 60) break;');
    expect(snapSrc).not.toContain('closest(`#${hostId}`)');
  });
});

// Keep textPart imported cleanly
void textPart;
