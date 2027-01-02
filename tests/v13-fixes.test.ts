import { describe, expect, it } from 'vitest';
import { isSensitiveField } from '~/shared/autofill';
import {
  emptyMemoryStore,
  isCardLikeField,
  redactTextForAi,
  upsertMemoryAnswer,
} from '~/shared/memory';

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
      expect(isSensitiveField({ label }), `isSensitiveField(${label})`).toBe(true);
    }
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
      const out = redactTextForAi(url, mem);
      expect(out, url).not.toContain('lea');
      expect(out, url).not.toContain('39');
      expect(out, url).not.toContain('Lilas');
      expect(out, url).not.toContain('coles');
    }

    // Bad % must never throw, and valid encoded email right beside it is still redacted.
    const badUrl = 'https://apply.example/ok?bad=%E0%A4%A&q=100%&email=lea%40example.com';
    const redacted = redactTextForAi(badUrl, mem);
    expect(redacted).not.toContain('lea');
    expect(redacted).toContain('bad=%E0%A4%A');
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
