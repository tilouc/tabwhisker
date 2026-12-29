// Shared local-only empty-field counter used by both the proactive hint
// (min 3 fields, skips blocked titles, requires a person field) and the
// `ask` view in the floating window (from 1 known field, even when the hint
// is dismissed or disabled). Zero AI, zero writes, never leaks names or values.

import { isSensitiveField } from '~/shared/autofill';
import {
  hasKnownPersonField,
  isBlockedApplicationTitle,
  matchFieldFromMemory,
  type FormFieldSummary,
  type MemoryStore,
} from '~/shared/memory';
import {
  extractSafetyMeta,
  extractSingleFieldForMemory,
  hasCardFieldInDocument,
  isElementVisiblyFillableDom,
  readFieldSectionHeading,
} from './snapshot';

export function isEligibleTextControl(
  el: Element,
  hostEl: Element | null,
): el is HTMLInputElement | HTMLTextAreaElement {
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) return false;
  if (el.disabled || el.readOnly) return false;
  if (hostEl && (el === hostEl || hostEl.contains(el))) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  const type = (el.type || '').trim().toLowerCase();
  return type === '' || type === 'text' || type === 'email' || type === 'tel' || type === 'url';
}

export function countEmptyVisibleTextFields(
  hostEl: Element | null,
): (HTMLInputElement | HTMLTextAreaElement)[] {
  const found: (HTMLInputElement | HTMLTextAreaElement)[] = [];
  for (const node of document.querySelectorAll('input, textarea')) {
    if (!isEligibleTextControl(node, hostEl)) continue;
    if (node.value.trim().length > 0) continue;
    if (!isElementVisiblyFillableDom(node, hostEl)) continue;
    found.push(node);
  }
  return found;
}

export function hasPasswordInput(container: Element | Document): boolean {
  for (const node of container.querySelectorAll('input[type="password"]')) {
    if (node instanceof HTMLInputElement && !node.disabled) {
      return true;
    }
  }
  return false;
}

export function hasLargeVisibleIframe(hostEl: Element | null): boolean {
  for (const node of document.querySelectorAll('iframe')) {
    if (hostEl && (node === hostEl || hostEl.contains(node))) continue;
    const rect = node.getBoundingClientRect();
    if (rect.width < 200 || rect.height < 100) continue;
    const cs = getComputedStyle(node);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity || '1') <= 0) {
      continue;
    }
    return true;
  }
  return false;
}

export interface LocalFieldCountResult {
  status: 'ok' | 'blocked';
  blockedReason?: 'card';
  known: number;
  total: number;
  bestGroupKnown: number;
  groups: (HTMLInputElement | HTMLTextAreaElement)[][];
  hasLargeIframe?: boolean;
}

export async function scanLocalPageFields(options: {
  hostEl: Element | null;
  hostId: string;
  loadMemory: () => Promise<MemoryStore>;
  topDomain: string | null;
  minEmptyPerGroup: number;
  minMatchedPerGroup: number;
  skipBlockedTitles: boolean;
  requirePersonField: boolean;
  checkAnyCardField: () => Promise<boolean>;
  isAborted?: () => boolean;
}): Promise<LocalFieldCountResult | null> {
  const {
    hostEl,
    hostId,
    topDomain,
    minEmptyPerGroup,
    minMatchedPerGroup,
    skipBlockedTitles,
    requirePersonField,
  } = options;

  // Step 1: check card fields in top frame before loading memory.
  if (hasCardFieldInDocument(hostEl, hostId)) {
    return { status: 'blocked', blockedReason: 'card', known: 0, total: 0, bestGroupKnown: 0, groups: [] };
  }

  const emptyFields = countEmptyVisibleTextFields(hostEl);
  if (emptyFields.length < minEmptyPerGroup) {
    return {
      status: 'ok',
      known: 0,
      total: emptyFields.length,
      bestGroupKnown: 0,
      groups: [],
      ...(hasLargeVisibleIframe(hostEl) ? { hasLargeIframe: true } : {}),
    };
  }

  if (skipBlockedTitles && isBlockedApplicationTitle(document.title)) {
    return { status: 'ok', known: 0, total: 0, bestGroupKnown: 0, groups: [] };
  }

  const groups = new Map<Element | Document, (HTMLInputElement | HTMLTextAreaElement)[]>();
  for (const el of emptyFields) {
    const key =
      el.form ?? el.closest('form, [role="form"], dialog, [role="dialog"]') ?? document;
    const list = groups.get(key);
    if (list) list.push(el);
    else groups.set(key, [el]);
  }
  const candidateGroups = [...groups.entries()].filter(
    ([, list]) => list.length >= minEmptyPerGroup,
  );
  if (!candidateGroups.length) {
    return { status: 'ok', known: 0, total: 0, bestGroupKnown: 0, groups: [] };
  }

  // Step 2: confirm no iframe holds a bank card field before reading memory.
  if (await options.checkAnyCardField()) {
    return { status: 'blocked', blockedReason: 'card', known: 0, total: 0, bestGroupKnown: 0, groups: [] };
  }
  if (options.isAborted?.()) return null;

  const memory = await options.loadMemory();
  if (options.isAborted?.()) return null;

  const matchedGroups: (HTMLInputElement | HTMLTextAreaElement)[][] = [];
  let bestGroupKnown = 0;
  let totalKnown = 0;
  let totalEmpty = 0;

  for (const [scope, fields] of candidateGroups) {
    if (scope instanceof Element && hasPasswordInput(scope)) continue;
    if (scope === document && hasPasswordInput(document)) continue;

    const summaries: FormFieldSummary[] = [];
    const matchedEls: (HTMLInputElement | HTMLTextAreaElement)[] = [];
    let blockedHeading = false;

    for (const el of fields) {
      const meta = extractSingleFieldForMemory(el, hostId, hostEl);
      if (!meta || meta.hasCardFieldInForm) {
        blockedHeading = true;
        break;
      }
      if (skipBlockedTitles && isBlockedApplicationTitle(meta.section)) {
        blockedHeading = true;
        break;
      }
      const liveSection = readFieldSectionHeading(el, hostId);
      if (isSensitiveField(extractSafetyMeta(el, meta.label, liveSection))) continue;
      summaries.push(meta);

      const match = matchFieldFromMemory(meta, memory, {
        topLevelDomain: topDomain,
        allowMemory: true,
        hasSiblingFirstName: meta.hasSiblingFirstName,
        hasSiblingFirstOrFullNameInSection: meta.hasSiblingFirstOrFullNameInSection,
        hasSiblingFirstOrFullNameInGroup: meta.hasSiblingFirstOrFullNameInGroup,
        hasCardFieldInForm: meta.hasCardFieldInForm,
      });
      if (match) matchedEls.push(el);
    }

    if (blockedHeading) continue;
    if (requirePersonField && !hasKnownPersonField(summaries)) continue;

    totalEmpty += summaries.length;
    totalKnown += matchedEls.length;

    if (matchedEls.length >= minMatchedPerGroup) {
      matchedGroups.push(matchedEls);
      if (matchedEls.length > bestGroupKnown) bestGroupKnown = matchedEls.length;
    }
  }

  return {
    status: 'ok',
    known: totalKnown,
    total: totalEmpty,
    bestGroupKnown,
    groups: matchedGroups,
    ...(totalKnown === 0 && hasLargeVisibleIframe(hostEl) ? { hasLargeIframe: true } : {}),
  };
}
