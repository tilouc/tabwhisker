// model ids are free text, so every lookup against a known-ids table has to
// cope with a snapshot or regional suffix the table has never heard of
// (`gpt-6.2-sol-2026-11-02`, `claude-opus-5-5@20260401`).

/** a character that can end a model id without changing which model it is. */
function isBoundary(char: string | undefined): boolean {
  return char === undefined || char === '-' || char === '.' || char === '@' || char === ':';
}

/**
 * exact match first, then the longest known id the given one starts with.
 * matching only at a separator keeps `gpt-5` from claiming `gpt-50`.
 */
export function matchKnown<T>(model: string, table: Record<string, T>): T | null {
  const id = model.trim().toLowerCase();
  if (!id) return null;

  const exact = table[id];
  if (exact !== undefined) return exact;

  let best: { length: number; value: T } | null = null;
  for (const [known, value] of Object.entries(table)) {
    if (!id.startsWith(known)) continue;
    if (!isBoundary(id[known.length])) continue;
    if (!best || known.length > best.length) best = { length: known.length, value };
  }
  return best?.value ?? null;
}

/** the same rule, when all you need is whether the id is in the list. */
export function matchesAny(model: string, known: readonly string[]): boolean {
  const table: Record<string, true> = {};
  for (const id of known) table[id] = true;
  return matchKnown(model, table) === true;
}
