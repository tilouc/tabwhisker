import { describe, expect, it } from 'vitest';
import { MAX_SNAPSHOT_FIELDS, type DomSnapshot } from '~/shared/autofill';
import {
  mergeFrameSnapshots,
  splitPlanByFrameForSuggestions,
  splitPlanByFrameRuns,
} from '~/shared/frame-merge';

const topFrameSnapshot: DomSnapshot = {
  snapshotId: 'snap-top',
  url: 'https://gemini.google.com/app',
  title: 'Gemini',
  viewport: { width: 1280, height: 800 },
  truncated: false,
  pageText: 'Culture Générale Ask Gemini',
  fields: [
    { index: 1, kind: 'button', label: 'Ask Gemini', rect: { x: 920, y: 940, w: 60, h: 30 } },
  ],
};

const quizFrameSnapshot: DomSnapshot = {
  snapshotId: 'snap-quiz',
  url: 'https://abc.scf.usercontent.goog/quiz',
  title: 'Culture Générale',
  viewport: { width: 900, height: 700 },
  truncated: false,
  pageText: 'Culture Générale Question 1 of 10 1. Quel est le plus grand océan de la Terre ?',
  fields: [
    { index: 1, kind: 'option', label: 'A. Océan Pacifique', rect: { x: 200, y: 200, w: 500, h: 50 } },
    { index: 2, kind: 'option', label: 'B. Océan Indien', rect: { x: 200, y: 270, w: 500, h: 50 } },
    { index: 3, kind: 'button', label: 'Next', rect: { x: 640, y: 550, w: 80, h: 40 } },
  ],
};

describe('mergeFrameSnapshots', () => {
  it('merges a parent chrome shell with an embedded cross-origin quiz frame', () => {
    const merged = mergeFrameSnapshots(
      [
        { frameId: 0, snapshot: topFrameSnapshot },
        { frameId: 7, snapshot: quizFrameSnapshot },
      ],
      'tab-snap-1',
    );
    expect(merged).not.toBeNull();
    expect(merged!.snapshot.snapshotId).toBe('tab-snap-1');
    expect(merged!.snapshot.fields).toHaveLength(4);
    // quiz frame with primary options comes ahead of generic chrome buttons.
    expect(merged!.snapshot.fields[0]).toMatchObject({ index: 1, kind: 'option', label: 'A. Océan Pacifique' });
    expect(merged!.snapshot.fields[2]).toMatchObject({ index: 3, kind: 'button', label: 'Next' });
    expect(merged!.snapshot.fields[3]).toMatchObject({ index: 4, kind: 'button', label: 'Ask Gemini' });
    expect(merged!.snapshot.pageText).toContain('Quel est le plus grand océan de la Terre ?');
    expect(merged!.routes.get(1)).toEqual({ frameId: 7, frameSnapshotId: 'snap-quiz', localIndex: 1 });
    expect(merged!.routes.get(3)).toEqual({ frameId: 7, frameSnapshotId: 'snap-quiz', localIndex: 3 });
    expect(merged!.routes.get(4)).toEqual({ frameId: 0, frameSnapshotId: 'snap-top', localIndex: 1 });
  });

  it('never lets generic parent chrome buttons starve subframe quiz options', () => {
    const noisyTop: DomSnapshot = {
      ...topFrameSnapshot,
      fields: Array.from({ length: MAX_SNAPSHOT_FIELDS }, (_, idx) => ({
        index: idx + 1,
        kind: 'button' as const,
        label: `Toolbar ${idx + 1}`,
        rect: { x: 10, y: idx * 5, w: 50, h: 20 },
      })),
    };
    const merged = mergeFrameSnapshots(
      [
        { frameId: 0, snapshot: noisyTop },
        { frameId: 7, snapshot: quizFrameSnapshot },
      ],
      'tab-snap-2',
    );
    expect(merged!.snapshot.truncated).toBe(true);
    expect(merged!.snapshot.fields).toHaveLength(MAX_SNAPSHOT_FIELDS);
    const labels = merged!.snapshot.fields.map((f) => f.label);
    expect(labels).toContain('A. Océan Pacifique');
    expect(labels).toContain('B. Océan Indien');
    expect(labels).toContain('Next');
  });
});

describe('splitPlanByFrameRuns & splitPlanByFrameForSuggestions', () => {
  it('keeps contiguous actions for the same subframe in a single ordered run', () => {
    const merged = mergeFrameSnapshots(
      [
        { frameId: 0, snapshot: topFrameSnapshot },
        { frameId: 7, snapshot: quizFrameSnapshot },
      ],
      'tab-snap-1',
    )!;

    const plan = {
      snapshotId: 'tab-snap-1',
      actions: [
        { op: 'click-option' as const, index: 1, label: 'A. Océan Pacifique' },
        { op: 'click' as const, index: 3, label: 'Next' },
      ],
    };

    const { runs, unroutedIndices } = splitPlanByFrameRuns(plan, merged.routes);
    expect(unroutedIndices).toEqual([]);
    expect(runs).toEqual([
      {
        frameId: 7,
        globalIndices: [1, 3],
        plan: {
          snapshotId: 'snap-quiz',
          actions: [
            { op: 'click-option', index: 1, label: 'A. Océan Pacifique' },
            { op: 'click', index: 3, label: 'Next' },
          ],
        },
      },
    ]);

    const suggestions = splitPlanByFrameForSuggestions(plan, merged.routes);
    expect([...suggestions.keys()]).toEqual([7]);
    expect(suggestions.get(7)?.actions.map((a) => a.index)).toEqual([1, 3]);
  });
});
