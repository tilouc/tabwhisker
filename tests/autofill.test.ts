import { describe, expect, it } from 'vitest';
import {
  describeAction,
  extractAutofillPlan,
  extractPartialAutofillPlan,
  formatSnapshotForPrompt,
  isAutofillMode,
  isSensitiveField,
  MAX_AUTOFILL_ACTIONS,
  MAX_AUTOFILL_VALUE_CHARS,
  stripStreamingAutofill,
  summarizeAutofillResult,
  type DomSnapshot,
} from '~/shared/autofill';

const sampleSnapshot: DomSnapshot = {
  snapshotId: 'snap-1',
  url: 'https://example.com/form',
  title: 'Example Quiz & Form',
  viewport: { width: 1280, height: 800 },
  truncated: false,
  fields: [
    {
      index: 1,
      kind: 'radio',
      group: 'Arrival time',
      label: '16:35',
      checked: false,
      rect: { x: 100, y: 200, w: 120, h: 24 },
    },
    {
      index: 2,
      kind: 'radio',
      group: 'Arrival time',
      label: '16:45',
      checked: false,
      rect: { x: 100, y: 230, w: 120, h: 24 },
    },
    {
      index: 3,
      kind: 'text',
      label: 'Working / explanation',
      value: '',
      rect: { x: 100, y: 300, w: 400, h: 36 },
    },
    {
      index: 4,
      kind: 'select',
      label: 'Unit',
      value: '',
      options: [
        { value: 'h', label: 'Hours' },
        { value: 'm', label: 'Minutes' },
      ],
      rect: { x: 100, y: 360, w: 180, h: 34 },
    },
    {
      index: 5,
      kind: 'contenteditable',
      label: 'Draft reply',
      rect: { x: 100, y: 420, w: 480, h: 90 },
    },
  ],
};

describe('isAutofillMode', () => {
  it('accepts only the three valid modes', () => {
    expect(isAutofillMode('suggest')).toBe(true);
    expect(isAutofillMode('auto')).toBe(true);
    expect(isAutofillMode('off')).toBe(true);
    expect(isAutofillMode('always')).toBe(false);
    expect(isAutofillMode(null)).toBe(false);
  });
});

describe('isSensitiveField', () => {
  it('blocks dangerous input types', () => {
    for (const inputType of ['password', 'file', 'hidden', 'submit', 'image', 'reset']) {
      expect(isSensitiveField({ tagName: 'input', inputType }), inputType).toBe(true);
    }
  });

  it('blocks sensitive autocomplete tokens', () => {
    for (const autocomplete of [
      'current-password',
      'new-password',
      'one-time-code',
      'cc-number',
      'cc-csc',
      'cc-exp',
    ]) {
      expect(isSensitiveField({ tagName: 'input', inputType: 'text', autocomplete }), autocomplete).toBe(
        true,
      );
    }
  });

  it('blocks password, payment, banking, and OTP fields in English and French', () => {
    const blocked = [
      { label: 'Password' },
      { label: 'Mot de passe' },
      { placeholder: 'Enter your card number' },
      { label: 'Numéro de carte bancaire' },
      { name: 'cvv' },
      { id: 'iban_input' },
      { name: 'userPassword' },
      { id: 'credit_card_number' },
      { label: '2FA verification code' },
      { label: 'Social Security Number' },
    ];
    for (const field of blocked) {
      expect(isSensitiveField({ tagName: 'input', inputType: 'text', ...field }), JSON.stringify(field)).toBe(true);
    }
  });

  it('blocks destructive, checkout, and payment action buttons', () => {
    for (const text of ['Pay now', 'Place order', 'Checkout', 'Delete account', 'Turn in']) {
      expect(isSensitiveField({ tagName: 'button', role: 'button', text }), text).toBe(true);
    }
  });

  it('allows normal form, writing, and quiz controls', () => {
    const allowed = [
      { tagName: 'input', inputType: 'text', label: 'Full name', name: 'full_name' },
      { tagName: 'input', inputType: 'text', label: 'Bicycle model', id: 'bicycle_id' },
      { tagName: 'input', inputType: 'text', label: 'Spin speed', name: 'spin_speed' },
      { tagName: 'input', inputType: 'email', label: 'Work email', autocomplete: 'email' },
      { tagName: 'textarea', label: 'Reply message' },
      { tagName: 'input', inputType: 'radio', label: 'Option B — 16:45' },
      { tagName: 'select', label: 'Country' },
      { tagName: 'div', role: 'textbox', label: 'Message body' },
    ];
    for (const field of allowed) {
      expect(isSensitiveField(field), field.label).toBe(false);
    }
  });
});

describe('formatSnapshotForPrompt', () => {
  it('returns empty string for an empty snapshot', () => {
    expect(formatSnapshotForPrompt({ ...sampleSnapshot, fields: [] })).toBe('');
  });

  it('formats numbered fields compactly with groups, options, and normalized coordinates', () => {
    const formatted = formatSnapshotForPrompt(sampleSnapshot);
    expect(formatted).toContain('Interactive fields currently visible on the page (5):');
    expect(formatted).toContain('Page: Example Quiz & Form');
    expect(formatted).toContain('[1] radio (group: "Arrival time") "16:35" checked=false @(100,200)');
    expect(formatted).toContain('[4] select "Unit" options=["h=Hours","m=Minutes"] @(100,360)');
  });

  it('marks truncated snapshots and includes pageText only when requested', () => {
    const withPage = { ...sampleSnapshot, truncated: true, pageText: 'Train leaves at 14:05.' };
    const withoutText = formatSnapshotForPrompt(withPage);
    expect(withoutText).toContain('(5, truncated)');
    expect(withoutText).not.toContain('Train leaves at 14:05.');

    const withText = formatSnapshotForPrompt(withPage, { includePageText: true });
    expect(withText).toContain('Visible page text excerpt:');
    expect(withText).toContain('Train leaves at 14:05.');
  });
});

describe('stripStreamingAutofill', () => {
  it('hides complete <AUTOFILL> blocks cleanly', () => {
    const raw =
      'B — 16:45.\n\nThe train takes 2.5 hours.\n<AUTOFILL>[{"op":"check","index":2}]</AUTOFILL>';
    expect(stripStreamingAutofill(raw)).toBe('B — 16:45.\n\nThe train takes 2.5 hours.');
  });

  it('hides an unclosed <AUTOFILL> block mid-stream', () => {
    const raw = 'B — 16:45.\n<AUTOFILL>[{"op":"check","ind';
    expect(stripStreamingAutofill(raw)).toBe('B — 16:45.');
  });

  it('hides trailing partial opening-tag prefixes while streaming', () => {
    for (const prefix of ['<', '<A', '<AU', '<AUT', '<AUTO', '<AUTOF', '<AUTOFILL']) {
      expect(stripStreamingAutofill(`Answer ready.\n${prefix}`), prefix).toBe('Answer ready.');
    }
  });

  it('preserves ordinary math inequalities and HTML/JSX code', () => {
    expect(stripStreamingAutofill('When x < 5 and y > 2, return <div>ok</div>.')).toBe(
      'When x < 5 and y > 2, return <div>ok</div>.',
    );
  });
});

describe('extractAutofillPlan', () => {
  it('extracts valid actions and strips the trailing tag from displayText', () => {
    const raw = [
      '**B — 16:45.**',
      '',
      '180 / 72 = 2.5 hours.',
      '<AUTOFILL>[{"op":"check","index":2,"label":"16:45"},{"op":"fill","index":3,"value":"180 / 72 = 2.5 h"},{"op":"select","index":4,"value":"h"}]</AUTOFILL>',
    ].join('\n');

    const extracted = extractAutofillPlan(raw, sampleSnapshot);
    expect(extracted.displayText).toBe('**B — 16:45.**\n\n180 / 72 = 2.5 hours.');
    expect(extracted.rejectedCount).toBe(0);
    expect(extracted.plan).toEqual({
      snapshotId: 'snap-1',
      actions: [
        { op: 'check', index: 2, label: '16:45' },
        { op: 'fill', index: 3, value: '180 / 72 = 2.5 h', label: 'Working / explanation' },
        { op: 'select', index: 4, value: 'h', label: 'Unit' },
      ],
    });
  });

  it('accepts fenced JSON and { actions: [...] } wrappers', () => {
    const raw = 'Done.\n<AUTOFILL>\n```json\n{"actions":[{"op":"fill","index":5,"value":"Hi there"}]}\n```\n</AUTOFILL>';
    const extracted = extractAutofillPlan(raw, sampleSnapshot);
    expect(extracted.plan?.actions).toEqual([
      { op: 'fill', index: 5, value: 'Hi there', label: 'Draft reply' },
    ]);
  });

  it('rejects unknown indexes, invalid ops, missing values, and oversized strings', () => {
    const huge = 'x'.repeat(MAX_AUTOFILL_VALUE_CHARS + 5);
    const raw = `Answer.\n<AUTOFILL>${JSON.stringify([
      { op: 'fill', index: 999, value: 'nope' },
      { op: 'eval', index: 3, value: 'alert(1)' },
      { op: 'select', index: 4, value: '   ' },
      { op: 'fill', index: 3, value: huge },
      { op: 'check', index: 2 },
    ])}</AUTOFILL>`;
    const extracted = extractAutofillPlan(raw, sampleSnapshot);
    expect(extracted.rejectedCount).toBe(4);
    expect(extracted.plan?.actions).toEqual([{ op: 'check', index: 2, label: '16:45' }]);
  });

  it('deduplicates repeated actions for the same field and enforces MAX_AUTOFILL_ACTIONS', () => {
    const actions = Array.from({ length: MAX_AUTOFILL_ACTIONS + 3 }, (_, idx) => ({
      op: 'fill',
      index: 3,
      value: `v${idx}`,
    }));
    const raw = `Answer.\n<AUTOFILL>${JSON.stringify(actions)}</AUTOFILL>`;
    const extracted = extractAutofillPlan(raw, sampleSnapshot);
    expect(extracted.rejectedCount).toBe(3);
    expect(extracted.plan?.actions).toHaveLength(1);
    expect(extracted.plan?.actions[0]!.value).toBe(`v${MAX_AUTOFILL_ACTIONS - 1}`);
  });

  it('returns null plan on malformed JSON without losing the visible answer', () => {
    const raw = 'Visible answer.\n<AUTOFILL>{not json</AUTOFILL>';
    const extracted = extractAutofillPlan(raw, sampleSnapshot);
    expect(extracted.displayText).toBe('Visible answer.');
    expect(extracted.plan).toBeNull();
    expect(extracted.rejectedCount).toBe(1);
  });
});

describe('extractPartialAutofillPlan', () => {
  it('extracts completed actions mid-stream before </AUTOFILL> arrives', () => {
    const partial =
      'Filled 2 fields.\n<AUTOFILL>[{"op":"check","index":2},{"op":"fill","index":3,"value":"180 / 72 = \\"2.5\\" h"},{"op":"select","in';
    const plan = extractPartialAutofillPlan(partial, sampleSnapshot);
    expect(plan).toEqual({
      snapshotId: 'snap-1',
      actions: [
        { op: 'check', index: 2, label: '16:45' },
        { op: 'fill', index: 3, value: '180 / 72 = "2.5" h', label: 'Working / explanation' },
      ],
    });
  });

  it('ignores unknown indices and returns null until at least one valid object closes', () => {
    expect(extractPartialAutofillPlan('Working…\n<AUTOFILL>[{"op":"fill","index":3', sampleSnapshot)).toBeNull();
    expect(extractPartialAutofillPlan('Working…\n<AUTOFILL>[{"op":"fill","index":99,"value":"x"}', sampleSnapshot)).toBeNull();
  });
});

describe('describeAction & summarizeAutofillResult', () => {
  it('describes actions in short lowercase labels', () => {
    expect(describeAction({ op: 'fill', index: 3, value: 'hello world' })).toBe('fill "hello world"');
    expect(describeAction({ op: 'fill', index: 3, value: '' })).toBe('clear field');
    expect(describeAction({ op: 'select', index: 4, value: 'Hours' })).toBe('select "Hours"');
    expect(describeAction({ op: 'check', index: 2, label: '16:45' })).toBe('check 16:45');
    expect(describeAction({ op: 'click-option', index: 2, label: 'Option B' })).toBe('pick Option B');
  });

  it('summarizes mixed outcomes cleanly', () => {
    expect(
      summarizeAutofillResult({
        ok: true,
        appliedCount: 2,
        totalCount: 3,
        outcomes: [
          { index: 1, op: 'fill', status: 'applied' },
          { index: 2, op: 'fill', status: 'applied-cdp' },
          { index: 3, op: 'fill', status: 'blocked' },
        ],
      }),
    ).toBe('filled 2/3 · 1 via cdp · 1 blocked');
  });
});
