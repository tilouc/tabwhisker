// token usage and, where we know the list price, what a turn cost.
//
// the model field is free text, so the table below can never be complete. that
// is deliberate: an unknown id shows token counts and no dollar figure rather
// than a number we made up. prices are usd per million tokens, standard tier,
// checked 2026-12-01.

import { matchKnown } from './match';
import type { ProviderId, Usage } from './types';

export interface Price {
  /** usd per 1m input tokens. */
  input: number;
  /** usd per 1m output tokens. */
  output: number;
}

/**
 * for the providers that charge more above a prompt-size threshold we list the
 * base tier only, and the ui says so, rather than quietly under-reporting a
 * long prompt.
 */
export const PRICES: Partial<Record<ProviderId, Record<string, Price>>> = {
  anthropic: {
    'claude-fable-5-2': { input: 8, output: 40 },
    'claude-fable-5-1': { input: 10, output: 50 },
    'claude-fable-5': { input: 10, output: 50 },
    'claude-opus-5-5': { input: 4, output: 20 },
    'claude-opus-5': { input: 5, output: 25 },
    'claude-opus-4-8': { input: 5, output: 25 },
    'claude-opus-4-7': { input: 5, output: 25 },
    'claude-opus-4-6': { input: 5, output: 25 },
    'claude-sonnet-5-5': { input: 2, output: 10 },
    'claude-sonnet-5': { input: 2, output: 10 },
    'claude-sonnet-4-6': { input: 3, output: 15 },
    'claude-haiku-5-5': { input: 0.1, output: 0.5 },
    'claude-haiku-4-5': { input: 1, output: 5 },
  },
  openai: {
    'gpt-6.2-astra': { input: 8, output: 40 },
    'gpt-6.2-sol': { input: 2, output: 10 },
    'gpt-6.1-sol': { input: 2, output: 10 },
    'gpt-6.1-terra': { input: 1, output: 5 },
    'gpt-6-astra': { input: 10, output: 50 },
    'gpt-6-sol': { input: 2, output: 10 },
    'gpt-6-luna': { input: 0.1, output: 0.5 },
    'gpt-5.6-sol': { input: 4, output: 20 },
    'gpt-5.6-terra': { input: 2, output: 12 },
    'gpt-5.6-luna': { input: 0.2, output: 1.2 },
    'gpt-5.5-pro': { input: 30, output: 180 },
    'gpt-5.5': { input: 5, output: 30 },
    'gpt-5.4-pro': { input: 30, output: 180 },
    'gpt-5.4-mini': { input: 0.75, output: 4.5 },
    'gpt-5.4-nano': { input: 0.2, output: 1.25 },
    'gpt-5.4': { input: 2.5, output: 15 },
    'gpt-5.2-pro': { input: 21, output: 168 },
    'gpt-5.2': { input: 1.75, output: 14 },
    'gpt-5.1': { input: 1.25, output: 10 },
    'gpt-5-pro': { input: 15, output: 120 },
    'gpt-5-mini': { input: 0.25, output: 2 },
    'gpt-5-nano': { input: 0.05, output: 0.4 },
    'gpt-5': { input: 1.25, output: 10 },
  },
  google: {
    'gemini-4-carbon': { input: 4, output: 20 },
    'gemini-4-argon': { input: 4, output: 20 },
    'gemini-4-neon': { input: 3, output: 15 },
    'gemini-4-hydrogen': { input: 1.5, output: 7.5 },
    'gemini-3.8-flash': { input: 0.75, output: 3.75 },
    'gemini-3.6-flash': { input: 0.75, output: 3.75 },
    'gemini-3.5-flash-lite': { input: 0.3, output: 2.5 },
    'gemini-3.1-flash-lite': { input: 0.25, output: 1.5 },
    'gemini-3-flash-preview': { input: 0.5, output: 3 },
    // the pro tiers charge more above a 200k-token prompt; base tier here.
    'gemini-3.1-pro-preview': { input: 2, output: 12 },
    'gemini-2.5-pro': { input: 1.25, output: 10 },
    'gemini-2.5-flash': { input: 0.3, output: 2.5 },
    'gemini-2.5-flash-lite': { input: 0.1, output: 0.4 },
  },
};

/**
 * the price for a model id, or null when we have none — which is how the ui
 * ends up showing token counts with no dollar figure.
 */
export function findPrice(provider: ProviderId, model: string): Price | null {
  const table = PRICES[provider];
  return table ? matchKnown(model, table) : null;
}

/** total dollars for one turn, or null when we have no price for the model. */
export function estimateCost(usage: Usage, price: Price | null): number | null {
  if (!price) return null;
  const billedInput = usage.inputTokens + (usage.cacheWriteTokens ?? 0) * 1.25 + (usage.cacheReadTokens ?? 0) * 0.1;
  return (billedInput * price.input + usage.outputTokens * price.output) / 1_000_000;
}

export function addUsage(a: Usage, b: Usage): Usage {
  const sum: Usage = {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
  };
  const cacheRead = (a.cacheReadTokens ?? 0) + (b.cacheReadTokens ?? 0);
  const cacheWrite = (a.cacheWriteTokens ?? 0) + (b.cacheWriteTokens ?? 0);
  if (cacheRead) sum.cacheReadTokens = cacheRead;
  if (cacheWrite) sum.cacheWriteTokens = cacheWrite;
  return sum;
}

/** 980 -> "980", 1500 -> "1.5k", 24000 -> "24k", 1_200_000 -> "1.2m". */
export function formatTokens(count: number): string {
  const n = Math.max(0, Math.round(count));
  if (n < 1000) return String(n);
  if (n < 1_000_000) {
    const k = n / 1000;
    return `${k < 10 ? k.toFixed(1).replace(/\.0$/, '') : Math.round(k)}k`;
  }
  const m = n / 1_000_000;
  return `${m < 10 ? m.toFixed(1).replace(/\.0$/, '') : Math.round(m)}m`;
}

/** small amounts keep their significant digits instead of rounding to $0.00. */
export function formatCost(dollars: number): string {
  if (dollars <= 0) return '$0';
  if (dollars < 0.01) return `$${dollars.toFixed(4)}`;
  if (dollars < 1) return `$${dollars.toFixed(3)}`;
  return `$${dollars.toFixed(2)}`;
}

/** the one-line readout under an answer, e.g. `3.2k in · 540 out · $0.0241`. */
export function formatUsage(usage: Usage, price: Price | null): string {
  const parts = [`${formatTokens(usage.inputTokens)} in`, `${formatTokens(usage.outputTokens)} out`];
  const cost = estimateCost(usage, price);
  if (cost !== null) parts.push(formatCost(cost));
  return parts.join(' · ');
}
