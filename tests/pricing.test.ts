import { describe, expect, it } from 'vitest';
import {
  addUsage,
  estimateCost,
  findPrice,
  formatCost,
  formatTokens,
  formatUsage,
  PRICES,
} from '~/shared/pricing';
import type { Usage } from '~/shared/types';

describe('findPrice', () => {
  it('finds an exact id', () => {
    expect(findPrice('anthropic', 'claude-opus-5-5')).toEqual({ input: 4, output: 20 });
    expect(findPrice('openai', 'gpt-6.2-sol')).toEqual({ input: 2, output: 10 });
    expect(findPrice('google', 'gemini-4-hydrogen')).toEqual({ input: 1.5, output: 7.5 });
  });

  it('ignores surrounding whitespace and case', () => {
    expect(findPrice('anthropic', '  CLAUDE-OPUS-5-5 ')).toEqual({ input: 4, output: 20 });
  });

  it('prices a dated or regional snapshot through its prefix', () => {
    expect(findPrice('openai', 'gpt-5.1-2026-04-14')).toEqual({ input: 1.25, output: 10 });
    expect(findPrice('anthropic', 'claude-opus-5-5@20260401')).toEqual({ input: 4, output: 20 });
  });

  it('prefers the longest matching id', () => {
    expect(findPrice('openai', 'gpt-5-mini')).toEqual({ input: 0.25, output: 2 });
    expect(findPrice('openai', 'gpt-5.4-nano')).toEqual({ input: 0.2, output: 1.25 });
  });

  it('only matches at a separator, so one id cannot claim another', () => {
    expect(findPrice('openai', 'gpt-50')).toBeNull();
    expect(findPrice('openai', 'gpt-5x-turbo')).toBeNull();
  });

  it('returns null for an unknown model, which is how cost gets omitted', () => {
    expect(findPrice('anthropic', 'claude-something-new')).toBeNull();
    expect(findPrice('google', '')).toBeNull();
    expect(findPrice('openai', 'claude-opus-5-5')).toBeNull();
  });
});

describe('estimateCost', () => {
  const usage: Usage = { inputTokens: 1_000_000, outputTokens: 1_000_000 };

  it('adds input and output at their own rates', () => {
    expect(estimateCost(usage, { input: 4, output: 20 })).toBeCloseTo(24, 10);
  });

  it('is null without a price, so the ui can leave the figure out', () => {
    expect(estimateCost(usage, null)).toBeNull();
  });

  it('bills cache writes above and cache reads below the input rate', () => {
    const cached: Usage = {
      inputTokens: 0,
      outputTokens: 0,
      cacheWriteTokens: 1_000_000,
      cacheReadTokens: 1_000_000,
    };
    expect(estimateCost(cached, { input: 4, output: 20 })).toBeCloseTo(4 * 1.25 + 4 * 0.1, 10);
  });

  it('is zero for an empty turn', () => {
    expect(estimateCost({ inputTokens: 0, outputTokens: 0 }, { input: 4, output: 20 })).toBe(0);
  });
});

describe('addUsage', () => {
  it('totals a multi turn conversation', () => {
    expect(addUsage({ inputTokens: 10, outputTokens: 5 }, { inputTokens: 1, outputTokens: 2 })).toEqual({
      inputTokens: 11,
      outputTokens: 7,
    });
  });

  it('leaves cache counters out when neither side reported any', () => {
    const total = addUsage({ inputTokens: 1, outputTokens: 1 }, { inputTokens: 1, outputTokens: 1 });
    expect(total.cacheReadTokens).toBeUndefined();
    expect(total.cacheWriteTokens).toBeUndefined();
  });

  it('keeps cache counters when one side has them', () => {
    const total = addUsage(
      { inputTokens: 1, outputTokens: 1, cacheReadTokens: 20 },
      { inputTokens: 1, outputTokens: 1 },
    );
    expect(total.cacheReadTokens).toBe(20);
  });
});

describe('formatTokens', () => {
  it('reads naturally at every magnitude', () => {
    expect(formatTokens(0)).toBe('0');
    expect(formatTokens(999)).toBe('999');
    expect(formatTokens(1000)).toBe('1k');
    expect(formatTokens(1500)).toBe('1.5k');
    expect(formatTokens(24_000)).toBe('24k');
    expect(formatTokens(1_200_000)).toBe('1.2m');
  });

  it('never shows a negative or fractional count', () => {
    expect(formatTokens(-12)).toBe('0');
    expect(formatTokens(12.7)).toBe('13');
  });
});

describe('formatCost', () => {
  it('keeps the digits that matter on small amounts', () => {
    expect(formatCost(0)).toBe('$0');
    expect(formatCost(0.0001234)).toBe('$0.0001');
    expect(formatCost(0.0241)).toBe('$0.024');
    expect(formatCost(3.14159)).toBe('$3.14');
  });
});

describe('formatUsage', () => {
  it('shows a cost when the model is priced', () => {
    expect(formatUsage({ inputTokens: 3200, outputTokens: 540 }, { input: 4, output: 20 })).toBe(
      '3.2k in · 540 out · $0.024',
    );
  });

  it('shows tokens only when it is not', () => {
    expect(formatUsage({ inputTokens: 3200, outputTokens: 540 }, null)).toBe('3.2k in · 540 out');
  });
});

describe('the price table itself', () => {
  it('quotes a positive input and output rate for every listed model', () => {
    for (const [provider, table] of Object.entries(PRICES)) {
      expect(Object.keys(table).length, provider).toBeGreaterThan(0);
      for (const [model, price] of Object.entries(table)) {
        expect(price.input, `${provider}/${model}`).toBeGreaterThan(0);
        expect(price.output, `${provider}/${model}`).toBeGreaterThanOrEqual(price.input);
      }
    }
  });
});
