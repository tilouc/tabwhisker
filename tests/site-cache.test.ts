import { describe, expect, it, vi } from 'vitest';
import type { DomSnapshot } from '~/shared/autofill';
import {
  buildCachedPlan,
  extractProfileFacts,
  fieldSignature,
  learnPlaybookActions,
  loadSiteCache,
  recordSiteCacheHit,
  recordSitePlaybookLearning,
  siteKeyForUrl,
} from '~/shared/site-cache';

const formSnapshot: DomSnapshot = {
  snapshotId: 'snap-form-1',
  url: 'https://jobs.example.com/positions/98412/apply?ref=home',
  title: 'Apply — Frontend Engineer',
  viewport: { width: 1280, height: 860 },
  truncated: false,
  fields: [
    {
      index: 1,
      kind: 'text',
      section: 'Candidate Info',
      label: 'First Name *',
      rect: { x: 100, y: 120, w: 300, h: 36 },
    },
    {
      index: 2,
      kind: 'text',
      section: 'Candidate Info',
      label: 'Email Address (required)',
      rect: { x: 100, y: 180, w: 300, h: 36 },
    },
    {
      index: 3,
      kind: 'select',
      section: 'Candidate Info',
      label: 'Country',
      options: [
        { value: 'FR', label: 'France' },
        { value: 'US', label: 'United States' },
      ],
      rect: { x: 100, y: 240, w: 300, h: 36 },
    },
    {
      index: 4,
      kind: 'button',
      label: 'Submit',
      rect: { x: 100, y: 320, w: 120, h: 36 },
    },
  ],
};

describe('siteKeyForUrl & fieldSignature', () => {
  it('collapses numeric and UUID path IDs so recurring SaaS forms share one playbook', () => {
    expect(siteKeyForUrl('https://jobs.example.com/positions/98412/apply?utm=1')).toBe(
      'https://jobs.example.com/positions/:id/apply',
    );
    expect(
      siteKeyForUrl('https://jobs.example.com/positions/550e8400-e29b-41d4-a716-446655440000/apply'),
    ).toBe('https://jobs.example.com/positions/:id/apply');
    expect(siteKeyForUrl('chrome://extensions')).toBeNull();
  });

  it('normalizes required markers and whitespace in field signatures', () => {
    const a = fieldSignature({ kind: 'text', section: 'Info', label: 'First Name *' });
    const b = fieldSignature({ kind: 'text', section: 'info', label: 'first name (required)' });
    expect(a).toBe(b);
  });
});

describe('extractProfileFacts', () => {
  it('parses Key: Value lines, splits full names, and finds inline contact URLs', () => {
    const facts = extractProfileFacts(
      'Name: Camille Laurent\nEmail: camille@acme.dev\nCompany: Acme\nLinkedIn: https://linkedin.com/in/camille',
    );
    expect(facts.get('name')).toBe('Camille Laurent');
    expect(facts.get('first_name')).toBe('Camille');
    expect(facts.get('last_name')).toBe('Laurent');
    expect(facts.get('email')).toBe('camille@acme.dev');
    expect(facts.get('company')).toBe('Acme');
    expect(facts.get('linkedin')).toBe('https://linkedin.com/in/camille');
  });
});

describe('learnPlaybookActions & buildCachedPlan (self-healing)', () => {
  const workProfile = 'Name: Camille Laurent\nEmail: camille@work.io';
  const personalProfile = 'Name: Alex Martin\nEmail: alex@home.org';

  it('learns profile-bound slots and replays dynamically across personas in 0 tokens', () => {
    const playbook = learnPlaybookActions(
      undefined,
      formSnapshot,
      [
        { op: 'fill', index: 1, value: 'Camille' },
        { op: 'fill', index: 2, value: 'camille@work.io' },
        { op: 'select', index: 3, value: 'FR' },
        { op: 'click', index: 4, label: 'Submit' }, // buttons must never be cached
      ],
      workProfile,
      'work',
    );

    expect(playbook).not.toBeNull();
    expect(Object.keys(playbook!.rules)).toHaveLength(3);

    // same persona replays all 3 form fields deterministically (excluding Submit button).
    const replayWork = buildCachedPlan(playbook!, formSnapshot, workProfile, 'work');
    expect(replayWork?.actions).toEqual([
      { op: 'fill', index: 1, value: 'Camille', label: 'First Name *' },
      { op: 'fill', index: 2, value: 'camille@work.io', label: 'Email Address (required)' },
      { op: 'select', index: 3, value: 'FR', label: 'Country' },
    ]);

    // switching persona dynamically swaps profile-slot fields (First Name & Email) if static country isn't mismatched.
    const profileOnlySnap: DomSnapshot = {
      ...formSnapshot,
      fields: formSnapshot.fields.slice(0, 2),
    };
    const replayPersonal = buildCachedPlan(playbook!, profileOnlySnap, personalProfile, 'personal');
    expect(replayPersonal?.actions).toEqual([
      { op: 'fill', index: 1, value: 'Alex', label: 'First Name *' },
      { op: 'fill', index: 2, value: 'alex@home.org', label: 'Email Address (required)' },
    ]);
  });

  it('bails out (returns null) for LLM self-healing when a field is renamed or newly added', () => {
    const playbook = learnPlaybookActions(
      undefined,
      formSnapshot,
      [
        { op: 'fill', index: 1, value: 'Camille' },
        { op: 'fill', index: 2, value: 'camille@work.io' },
        { op: 'select', index: 3, value: 'FR' },
      ],
      workProfile,
      'work',
    );

    const mutatedSnapshot: DomSnapshot = {
      ...formSnapshot,
      fields: [
        ...formSnapshot.fields.slice(0, 3),
        {
          index: 5,
          kind: 'text',
          section: 'Candidate Info',
          label: 'Portfolio URL',
          rect: { x: 100, y: 290, w: 300, h: 36 },
        },
      ],
    };

    expect(buildCachedPlan(playbook!, mutatedSnapshot, workProfile, 'work')).toBeNull();
  });

  it('never replays statically on quiz pages containing choice option cards', () => {
    const playbook = learnPlaybookActions(
      undefined,
      formSnapshot,
      [
        { op: 'fill', index: 1, value: 'Camille' },
        { op: 'fill', index: 2, value: 'camille@work.io' },
        { op: 'select', index: 3, value: 'FR' },
      ],
      workProfile,
      'work',
    );
    const quizSnap: DomSnapshot = {
      ...formSnapshot,
      fields: [
        ...formSnapshot.fields.slice(0, 3),
        { index: 9, kind: 'option', label: 'A. Pacific Ocean', rect: { x: 100, y: 400, w: 300, h: 44 } },
      ],
    };
    expect(buildCachedPlan(playbook!, quizSnap, workProfile, 'work')).toBeNull();
  });

  it('serializes concurrent recordSitePlaybookLearning writes without losing entries', async () => {
    const originalChrome = (globalThis as { chrome?: unknown }).chrome;
    const localBacking: Record<string, unknown> = {};
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: localBacking[key] })),
          set: vi.fn(async (items: Record<string, unknown>) => {
            await new Promise((r) => setTimeout(r, 5));
            Object.assign(localBacking, items);
          }),
          remove: vi.fn(async (key: string) => {
            delete localBacking[key];
          }),
        },
        onChanged: { addListener: vi.fn() },
      },
    };

    try {
      const snapA: DomSnapshot = { ...formSnapshot, url: 'https://a.example.com/form' };
      const snapB: DomSnapshot = { ...formSnapshot, url: 'https://b.example.com/form' };
      await Promise.all([
        recordSitePlaybookLearning(
          snapA,
          [
            { op: 'fill', index: 1, value: 'Camille' },
            { op: 'fill', index: 2, value: 'camille@work.io' },
          ],
          workProfile,
          'work',
        ),
        recordSitePlaybookLearning(
          snapB,
          [
            { op: 'fill', index: 1, value: 'Camille' },
            { op: 'fill', index: 2, value: 'camille@work.io' },
          ],
          workProfile,
          'work',
        ),
      ]);
      await recordSiteCacheHit('https://a.example.com/form');

      const cache = await loadSiteCache();
      expect(Object.keys(cache).sort()).toEqual([
        'https://a.example.com/form',
        'https://b.example.com/form',
      ]);
      expect(cache['https://a.example.com/form']?.hits).toBe(1);
    } finally {
      (globalThis as { chrome?: unknown }).chrome = originalChrome;
    }
  });
});
