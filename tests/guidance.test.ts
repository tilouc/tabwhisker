import { describe, expect, it } from 'vitest';
import {
  extractGuidance,
  extractGuidanceMarks,
  extractNextActions,
  scoreCircleSnapCandidate,
  stripStreamingTags,
} from '~/shared/guidance';

describe('extractGuidanceMarks', () => {
  it('parses [POINT] and [RECT] with normalized 0..1000 clamping and optional labels', () => {
    const raw = [
      'Click B to submit.',
      '[POINT 420 680 "answer B"]',
      '[RECT 100 200 500 350 "buggy loop"]',
      '[POINT 1400 -20 "clamped"]',
    ].join('\n');

    expect(extractGuidanceMarks(raw)).toEqual([
      { kind: 'point', x: 420, y: 680, label: 'answer B' },
      { kind: 'point', x: 1000, y: 0, label: 'clamped' },
      { kind: 'rect', x1: 100, y1: 200, x2: 500, y2: 350, label: 'buggy loop' },
    ]);
  });

  it('normalizes inverted rect corners and skips degenerate rects', () => {
    const raw = '[RECT 500 400 200 100 "flipped"] [RECT 10 10 11 11 "tiny"]';
    expect(extractGuidanceMarks(raw)).toEqual([
      { kind: 'rect', x1: 200, y1: 100, x2: 500, y2: 400, label: 'flipped' },
    ]);
  });
});

describe('extractNextActions', () => {
  it('extracts up to 3 lowercase deduplicated chips and tolerates fenced json', () => {
    const raw =
      'Done.\n<NEXT_ACTIONS>```json\n["Explain Step 2", "explain step 2", "Add edge-case tests", "Simplify", "Fourth ignored"]\n```</NEXT_ACTIONS>';
    expect(extractNextActions(raw)).toEqual([
      'explain step 2',
      'add edge-case tests',
      'simplify',
    ]);
  });
});

describe('stripStreamingTags (anti-leak streaming)', () => {
  it('hides complete and partial [POINT], [RECT], <NEXT_ACTIONS>, and <AUTOFILL> fragments', () => {
    expect(stripStreamingTags('Answer is 42.\n[POINT 200 300 "here"]\n<NEXT_ACTIONS>["why?"]</NEXT_ACTIONS>')).toBe(
      'Answer is 42.',
    );
    expect(stripStreamingTags('Answer is 42.\n[POINT 200')).toBe('Answer is 42.');
    expect(stripStreamingTags('Answer is 42.\n[RECT 10 20')).toBe('Answer is 42.');
    expect(stripStreamingTags('Answer is 42.\n<NEXT_ACT')).toBe('Answer is 42.');
    expect(stripStreamingTags('Answer is 42.\n<AUTOFILL>[{"op":"fill"')).toBe('Answer is 42.');
  });

  it('preserves normal markdown brackets and math cleanly', () => {
    expect(stripStreamingTags('Check [docs](https://example.com) and array[0].')).toBe(
      'Check [docs](https://example.com) and array[0].',
    );
  });
});

describe('extractGuidance', () => {
  it('separates clean prose, marks, and chips in one pass', () => {
    const out = extractGuidance(
      'The bug is on line 14.\n[RECT 80 300 640 360 "off-by-one"]\n<NEXT_ACTIONS>["show fix","write test"]</NEXT_ACTIONS>',
    );
    expect(out.displayText).toBe('The bug is on line 14.');
    expect(out.marks).toHaveLength(1);
    expect(out.nextActions).toEqual(['show fix', 'write test']);
  });
});

describe('scoreCircleSnapCandidate', () => {
  it('scores tightly circled semantic blocks high and rejects giant full-page wrappers', () => {
    const lasso = { left: 95, top: 195, right: 510, bottom: 355, width: 415, height: 160 };
    const codeBlock = { left: 100, top: 200, right: 500, bottom: 350, width: 400, height: 150 };
    const pageWrapper = { left: 0, top: 0, right: 1280, bottom: 800, width: 1280, height: 800 };

    const goodScore = scoreCircleSnapCandidate(codeBlock, lasso, {
      viewportWidth: 1280,
      viewportHeight: 800,
      semanticBoost: 0.08,
    });
    const badScore = scoreCircleSnapCandidate(pageWrapper, lasso, {
      viewportWidth: 1280,
      viewportHeight: 800,
    });

    expect(goodScore).toBeGreaterThanOrEqual(0.95);
    expect(badScore).toBe(0);
  });
});
