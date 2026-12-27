import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isSensitiveField, type DomSnapshot } from '~/shared/autofill';
import {
  buildMemoryPlan,
  emptyMemoryStore,
  emptyTabFilledValues,
  isCardLikeField,
  redactSnapshotForAi,
  redactTextForAi,
  upsertMemoryAnswer,
} from '~/shared/memory';

const RECT = { x: 0, y: 0, w: 0.2, h: 0.05 };

function makeSnapshot(fields: DomSnapshot['fields'], url = 'https://apply.example/form'): DomSnapshot {
  return {
    snapshotId: 'snap-1',
    url,
    title: 'internship application',
    viewport: { width: 1280, height: 800 },
    fields,
    truncated: false,
    pageText: '',
  };
}

describe('v13 fix 1: remember-save uses shown-remember items surviving SPA navigation', () => {
  it('stores shown bubble items separately, checks them in remember-save, and clears them on close/actions', () => {
    const bgSrc = readFileSync('src/background/index.ts', 'utf8');
    const remSaveBlock = bgSrc.slice(
      bgSrc.indexOf("case 'remember-save':"),
      bgSrc.indexOf("case 'remember-ignore':"),
    );
    const remIgnoreBlock = bgSrc.slice(
      bgSrc.indexOf("case 'remember-ignore':"),
      bgSrc.indexOf("case 'remember-mute-site':"),
    );
    const remMuteBlock = bgSrc.slice(
      bgSrc.indexOf("case 'remember-mute-site':"),
      bgSrc.indexOf("case 'list-tabs':"),
    );
    const tabRemovedBlock = bgSrc.slice(bgSrc.indexOf('chrome.tabs.onRemoved.addListener'));

    // Every show-remember-bubble push goes through a helper that saves shown items for the tab.
    expect(bgSrc).toContain('saveShownRemember');
    expect(remSaveBlock).toContain('loadShownRemember');
    expect(remSaveBlock).not.toContain('loadPendingRemember');
    expect(remSaveBlock).toContain('clearShownRemember');
    expect(remSaveBlock).toContain('savedCount === 0');
    expect(remIgnoreBlock).toContain('clearShownRemember');
    expect(remMuteBlock).toContain('clearShownRemember');
    expect(tabRemovedBlock).toContain('clearShownRemember');

    // Bubble must not hide before confirming remember-save succeeded.
    const bubbleSrc = readFileSync('src/content/remember-bubble.ts', 'utf8');
    const saveClickIdx = bubbleSrc.indexOf("saveBtn.addEventListener('click'");
    const ignoreClickIdx = bubbleSrc.indexOf("const ignoreBtn = document.createElement('button')");
    const saveClickBlock = bubbleSrc.slice(saveClickIdx, ignoreClickIdx);
    const sendIdx = saveClickBlock.indexOf("type: 'remember-save'");
    const hideAfterSendIdx = saveClickBlock.indexOf('hide()', sendIdx);
    expect(saveClickBlock.slice(0, sendIdx)).not.toContain('hide()');
    expect(hideAfterSendIdx).toBeGreaterThan(sendIdx);
    expect(saveClickBlock).toContain('reply?.ok');
  });
});

describe('v13 fix 2: expiry date alone never turns a page into a bank card page', () => {
  it('does not treat passport expiry date or bare expiration labels as bank card fields', () => {
    for (const label of [
      'passport expiry date',
      "date d'expiration du passeport",
      'expiry date',
      'expiration date',
      "date d'expiration",
    ]) {
      expect(isCardLikeField({ label }), `isCardLikeField(${label})`).toBe(false);
      // The field itself stays skipped as sensitive.
      expect(isSensitiveField({ label }), `isSensitiveField(${label})`).toBe(true);
    }
  });

  it('fills normal fields on an internship form containing passport expiry date', () => {
    let mem = emptyMemoryStore();
    mem = upsertMemoryAnswer(mem, { label: 'first name', value: 'Lea', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'last name', value: 'Martin', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'email', value: 'lea@example.com', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'phone', value: '06 39 98 12 34', personScope: 'self' });

    const snap = makeSnapshot([
      { index: 0, kind: 'text', inputType: 'text', label: 'first name', value: '', rect: RECT },
      { index: 1, kind: 'text', inputType: 'text', label: 'last name', value: '', rect: RECT },
      { index: 2, kind: 'text', inputType: 'email', label: 'email', value: '', rect: RECT },
      { index: 3, kind: 'text', inputType: 'tel', label: 'phone', value: '', rect: RECT },
      { index: 4, kind: 'text', inputType: 'text', label: 'passport expiry date', value: '', rect: RECT },
    ]);

    const result = buildMemoryPlan(snap, mem, {
      allowMemory: true,
      topLevelDomain: 'apply.example',
    });
    expect(result.hasCardFieldInForm).toBeFalsy();
    expect(result.plan?.actions.map((a) => a.index)).toEqual([0, 1, 2, 3]);
  });
});

describe('v13 fix 3: redact URL-encoded emails, phones, and addresses without breaking bad %', () => {
  it('redacts encoded email, phone, and address forms in URLs and survives bad % sequences', () => {
    let mem = emptyMemoryStore();
    mem = upsertMemoryAnswer(mem, { label: 'email', value: 'lea@example.com', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, { label: 'phone', value: '06 39 98 12 34', personScope: 'self' });
    mem = upsertMemoryAnswer(mem, {
      label: 'address',
      value: '12 rue des Lilas',
      personScope: 'self',
    });
    mem = upsertMemoryAnswer(mem, {
      label: 'adresse',
      value: '12 allée des Écoles',
      personScope: 'self',
    });

    const filled = emptyTabFilledValues();
    const cases = [
      'https://apply.example/ok?email=lea%40example.com',
      'https://apply.example/ok?email=lea%40example.com&step=2',
      'https://apply.example/ok?phone=%2B33639981234',
      'https://apply.example/ok?phone=%2b33%206%2039%2098%2012%2034',
      'https://apply.example/ok?phone=%2B33+6+39+98+12+34',
      'https://apply.example/ok?a=12+rue+des+Lilas',
      'https://apply.example/ok?a=12%20rue%20des%20Lilas',
      'https://apply.example/ok?a=12%20all%C3%A9e%20des%20%C3%89coles',
      'https://apply.example/ok?a=12+all%c3%a9e+des+%c3%89coles',
    ];
    for (const url of cases) {
      const out = redactTextForAi(url, mem, filled);
      expect(out, url).not.toContain('lea');
      expect(out, url).not.toContain('39');
      expect(out, url).not.toContain('Lilas');
      expect(out, url).not.toContain('coles');
    }

    // Bad % must never throw, and valid encoded email right beside it is still redacted.
    const badUrl = 'https://apply.example/ok?bad=%E0%A4%A&q=100%&email=lea%40example.com';
    const redacted = redactSnapshotForAi(
      makeSnapshot([], badUrl),
      mem,
      filled,
    );
    expect(redacted.url).not.toContain('lea');
    expect(redacted.url).toContain('bad=%E0%A4%A');
  });
});

describe('v13 fix 4: num_carte and numCarte are treated as card fields, num_carte_etudiant stays allowed', () => {
  it('blocks num_carte and numCarte while keeping num_carte_etudiant allowed', () => {
    for (const name of ['num_carte', 'numCarte']) {
      expect(isCardLikeField({ label: 'numéro', name }), `card(${name})`).toBe(true);
      expect(isSensitiveField({ label: 'numéro', name }), `sensitive(${name})`).toBe(true);
    }
    for (const name of ['num_carte_etudiant', 'numCarteEtudiant']) {
      expect(isCardLikeField({ label: 'numéro étudiant', name }), `card(${name})`).toBe(false);
      expect(isSensitiveField({ label: 'numéro étudiant', name }), `sensitive(${name})`).toBe(false);
    }
  });
});
