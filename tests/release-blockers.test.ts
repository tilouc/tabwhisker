import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { prepareAskRequest } from '~/app/tabs/shared';
import { isSensitiveField, type DomSnapshot } from '~/shared/autofill';
import { mergeFrameSnapshots } from '~/shared/frame-merge';
import {
  coerceMemoryStore,
  detectPersonScope,
  emptyMemoryStore,
  isCardLikeField,
  looksLikeSensitiveValue,
  MEMORY_KEY,
  redactTextForAi,
  runOneTimeLegacyUpgrade,
  upsertMemoryAnswer,
} from '~/shared/memory';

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

  it('propagates hasCardFieldInForm through mergeFrameSnapshots', () => {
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

  it('refuses IBAN (mod 97), French RIB (key), French NIR (13+key), US SSN, and Luhn cards even inside text', () => {
    const validRib = makeValidFrenchRib('30006', '00001', '12345678901');
    const validNir = makeValidFrenchNir('1990559123456');

    expect(looksLikeSensitiveValue('FR76 3000 6000 0112 3456 7890 189')).toBe(true);
    expect(looksLikeSensitiveValue('my iban is DE89 3704 0044 0532 0130 00 ok')).toBe(true);
    expect(looksLikeSensitiveValue(`rib: ${validRib} merci`)).toBe(true);
    expect(looksLikeSensitiveValue(`secu ${validNir}`)).toBe(true);
    expect(looksLikeSensitiveValue('ssn is 123-45-6789.')).toBe(true);
    expect(looksLikeSensitiveValue('my card 4532 0151 1283 0366!')).toBe(true);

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
      ignoredSites: ['old-muted.fr'],
    };
    const coerced = coerceMemoryStore(rawMem);
    expect(coerced.entries['self:rib']).toBeUndefined();
    expect(coerced.entries['self:email']?.answers.map((a) => a.id)).toEqual(['a2']);
    expect('sitePreferences' in coerced).toBe(false);
    expect('ignoredSites' in coerced).toBe(false);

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

describe('release blocker 3: AI redaction', () => {
  it('redacts emails, phones in every format, and addresses while keeping city names intact', () => {
    let mem = emptyMemoryStore();
    mem = upsertMemoryAnswer(mem, { label: 'email', value: 'lea@example.com', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'phone', value: '06 39 98 12 34', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'address', value: '14 rue Nationale', personScope: 'self' });

    const out = redactTextForAi(
      'Contact: lea@example.com, +33639981234, 0033 6 39 98 12 34, 06.39.98.12.34, 14 rue Nationale à Lille.',
      mem,
    );
    expect(out).not.toContain('lea@example.com');
    expect(out).not.toContain('+33639981234');
    expect(out).not.toContain('0033 6 39 98 12 34');
    expect(out).not.toContain('06.39.98.12.34');
    expect(out).not.toContain('14 rue Nationale');
    expect(out).toContain('Lille');
  });

  it('redacts page title/url/text in prepareAskRequest while keeping user typed question untouched', () => {
    let mem = emptyMemoryStore();
    mem = upsertMemoryAnswer(mem, { label: 'email', value: 'lea@example.com', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'phone', value: '06 39 98 12 34', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'address', value: '14 rue Nationale', personScope: 'self' });

    const prepared = prepareAskRequest({
      question: 'mon email perso est lea@example.com aide moi',
      priorEntries: [],
      page: {
        title: 'CV lea@example.com',
        url: 'https://tab2.fr/cv?tel=06.39.98.12.34',
        text: 'Adresse: 14 rue Nationale, Lille. Tel: 0033 6 39 98 12 34',
      },
      memory: mem,
      settings: { replyLanguage: 'auto', aiNotes: '' },
    });

    const userPrompt = prepared.turns[0]!.parts.map((p) => p.text).join('\n');
    expect(userPrompt).toContain('mon email perso est lea@example.com aide moi');
    expect(userPrompt).not.toContain('06.39.98.12.34');
    expect(userPrompt).not.toContain('0033 6 39 98 12 34');
    expect(userPrompt).not.toContain('14 rue Nationale');
    expect(userPrompt).not.toContain('CV lea@example.com');
    expect(userPrompt).toContain('Lille');
  });
});

describe('release blocker 4, 5, 6, 7', () => {
  it('removes chrome.debugger/cdp code and keeps snapshot.ts clean', () => {
    expect(existsSync('src/background/cdp.ts')).toBe(false);
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    expect(pkg.scripts['build:cdp']).toBeUndefined();

    const snapSrc = readFileSync('src/content/snapshot.ts', 'utf8');
    expect(snapSrc).not.toContain('if (out.length >= 60) break;');
    expect(snapSrc).not.toContain('closest(`#${hostId}`)');
  });

  it('scopes emergency/associate/org fields away from self', () => {
    expect(detectPersonScope('téléphone', 'personne à prévenir en cas de problème')).toBe('emergency');
    expect(detectPersonScope('téléphone', 'à prévenir')).toBe('emergency');
    expect(detectPersonScope('phone', 'person to notify')).toBe('emergency');
    expect(detectPersonScope('phone', 'next of kin')).toBe('emergency');
    expect(detectPersonScope('email', 'compte de mon associé')).toBe('other');
    expect(detectPersonScope('email', 'business partner')).toBe('other');
    expect(detectPersonScope('téléphone', 'mairie')).not.toBe('self');
    expect(detectPersonScope('téléphone', 'préfecture')).not.toBe('self');
  });

  it('clears runtime caches in background on withdraw/erase', () => {
    const bgSrc = readFileSync('src/background/index.ts', 'utf8');
    expect(bgSrc).toContain('openTabsCache = null');
    expect(bgSrc).toContain('panelAuthCache = null');
    expect(bgSrc).toContain('isAuthorizedPanelSender(sender)');
  });
});
