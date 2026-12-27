// pure multi-frame snapshot merging and action routing helpers.
// lets tabwhisker inspect and interact with cross-origin iframes (such as
// Gemini Canvas, embedded quizzes, and LMS frames) as one seamless snapshot.

import {
  isStepAdvanceLabel,
  MAX_SNAPSHOT_FIELDS,
  MAX_SNAPSHOT_FIELDS_PAGE,
  type AutofillAction,
  type AutofillPlan,
  type AutofillScope,
  type DomSnapshot,
  type SnapshotField,
} from './autofill';

export interface FrameSnapshotEntry {
  frameId: number;
  snapshot: DomSnapshot;
}

export interface FrameFieldRoute {
  frameId: number;
  frameSnapshotId: string;
  localIndex: number;
}

export interface MergedTabSnapshot {
  snapshot: DomSnapshot;
  routes: Map<number, FrameFieldRoute>;
}

export interface OrderedFrameRun {
  frameId: number;
  plan: AutofillPlan;
  globalIndices: number[];
}

const MAX_MERGED_PAGE_TEXT = 3600;
const MAX_MERGED_PAGE_TEXT_PAGE = 16_000;

function fieldPriority(field: SnapshotField): number {
  if (field.kind !== 'button') return 0;
  if (isStepAdvanceLabel(field.label)) return 0;
  return 1;
}

function mergePageText(entries: FrameSnapshotEntry[], maxChars: number): string | undefined {
  // prioritize frames that actually have interactive controls (especially
  // non-generic controls like quiz options or form inputs) so embedded quiz
  // questions appear cleanly alongside any outer page context.
  const ranked = [...entries].sort((a, b) => {
    const aPrimary = a.snapshot.fields.filter((f) => fieldPriority(f) === 0).length;
    const bPrimary = b.snapshot.fields.filter((f) => fieldPriority(f) === 0).length;
    if (bPrimary !== aPrimary) return bPrimary - aPrimary;
    if (b.snapshot.fields.length !== a.snapshot.fields.length) {
      return b.snapshot.fields.length - a.snapshot.fields.length;
    }
    return a.frameId - b.frameId;
  });

  const parts: string[] = [];
  const seen = new Set<string>();
  let total = 0;

  for (const entry of ranked) {
    const text = entry.snapshot.pageText?.trim();
    if (!text) continue;
    if (seen.has(text)) continue;
    seen.add(text);

    const remaining = maxChars - total;
    if (remaining <= 40) break;
    if (text.length <= remaining) {
      parts.push(text);
      total += text.length + 2;
    } else {
      parts.push(`${text.slice(0, remaining - 1).trimEnd()}…`);
      total = maxChars;
      break;
    }
  }

  const joined = parts.join('\n\n').trim();
  return joined || undefined;
}

/**
 * merges DOM snapshots gathered from the top frame and any subframes into a
 * single indexed DomSnapshot + routing table back to each owning frame.
 */
export function mergeFrameSnapshots(
  entries: FrameSnapshotEntry[],
  mergedSnapshotId: string,
  scope?: AutofillScope,
): MergedTabSnapshot | null {
  if (!entries.length) return null;

  const topEntry = entries.find((e) => e.frameId === 0) ?? entries[0]!;
  const resolvedScope = scope ?? topEntry.snapshot.scope;
  const maxFields = resolvedScope === 'page' ? MAX_SNAPSHOT_FIELDS_PAGE : MAX_SNAPSHOT_FIELDS;
  const maxPageText = resolvedScope === 'page' ? MAX_MERGED_PAGE_TEXT_PAGE : MAX_MERGED_PAGE_TEXT;
  const nonEmpty = entries.filter((e) => e.snapshot.fields.length > 0);

  // fast path: only one frame exists and it is the top frame (or the only frame with fields
  // is the top frame and no subframe has extra page text).
  if (entries.length === 1) {
    const only = entries[0]!;
    const routes = new Map<number, FrameFieldRoute>();
    for (const field of only.snapshot.fields) {
      routes.set(field.index, {
        frameId: only.frameId,
        frameSnapshotId: only.snapshot.snapshotId,
        localIndex: field.index,
      });
    }
    return {
      snapshot: resolvedScope ? { ...only.snapshot, scope: resolvedScope } : only.snapshot,
      routes,
    };
  }

  interface TaggedField {
    frameId: number;
    frameSnapshotId: string;
    field: SnapshotField;
    priority: number;
    frameOrder: number;
    localOrder: number;
  }

  // order frames so frames carrying primary controls (options/inputs/step buttons)
  // are never starved by a parent shell full of generic chrome buttons.
  const orderedFrames = [...nonEmpty].sort((a, b) => {
    const aPrimary = a.snapshot.fields.filter((f) => fieldPriority(f) === 0).length;
    const bPrimary = b.snapshot.fields.filter((f) => fieldPriority(f) === 0).length;
    if (aPrimary > 0 && bPrimary === 0) return -1;
    if (bPrimary > 0 && aPrimary === 0) return 1;
    return a.frameId - b.frameId;
  });

  const tagged: TaggedField[] = [];
  orderedFrames.forEach((entry, frameOrder) => {
    entry.snapshot.fields.forEach((field, localOrder) => {
      tagged.push({
        frameId: entry.frameId,
        frameSnapshotId: entry.snapshot.snapshotId,
        field,
        priority: fieldPriority(field),
        frameOrder,
        localOrder,
      });
    });
  });

  let kept = tagged;
  let truncated = entries.some((e) => e.snapshot.truncated);
  if (tagged.length > maxFields) {
    truncated = true;
    const byPriority = [...tagged].sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      if (a.frameOrder !== b.frameOrder) return a.frameOrder - b.frameOrder;
      return a.localOrder - b.localOrder;
    });
    const selected = new Set(byPriority.slice(0, maxFields));
    kept = tagged.filter((item) => selected.has(item));
  }

  const routes = new Map<number, FrameFieldRoute>();
  const fields: SnapshotField[] = kept.map((item, idx) => {
    const globalIndex = idx + 1;
    routes.set(globalIndex, {
      frameId: item.frameId,
      frameSnapshotId: item.frameSnapshotId,
      localIndex: item.field.index,
    });
    return { ...item.field, index: globalIndex };
  });

  const pageText = mergePageText(entries, maxPageText);
  const titleFrame = nonEmpty.find((e) => e.snapshot.title.trim()) ?? topEntry;
  const hasCardFieldInForm = entries.some((e) => e.snapshot.hasCardFieldInForm === true);
  const hasCaptchaFrame = entries.some((e) => e.snapshot.hasCaptchaFrame === true);

  return {
    snapshot: {
      snapshotId: mergedSnapshotId,
      url: topEntry.snapshot.url,
      title: topEntry.snapshot.title || titleFrame.snapshot.title,
      viewport: topEntry.snapshot.viewport,
      ...(resolvedScope ? { scope: resolvedScope } : {}),
      fields,
      truncated,
      ...(hasCardFieldInForm ? { hasCardFieldInForm: true } : {}),
      ...(hasCaptchaFrame ? { hasCaptchaFrame: true } : {}),
      ...(pageText ? { pageText } : {}),
    },
    routes,
  };
}

/**
 * splits a merged AutofillPlan into contiguous per-frame runs while preserving
 * exact action execution order (so option click -> Next click in the same frame
 * executes together with pacing and disabled-wait intact).
 */
export function splitPlanByFrameRuns(
  plan: AutofillPlan,
  routes: Map<number, FrameFieldRoute>,
): { runs: OrderedFrameRun[]; unroutedIndices: number[] } {
  const runs: OrderedFrameRun[] = [];
  const unroutedIndices: number[] = [];

  for (const action of plan.actions) {
    const route = routes.get(action.index);
    if (!route) {
      unroutedIndices.push(action.index);
      continue;
    }

    const localAction: AutofillAction = { ...action, index: route.localIndex };
    const last = runs[runs.length - 1];
    if (last && last.frameId === route.frameId && last.plan.snapshotId === route.frameSnapshotId) {
      last.plan.actions.push(localAction);
      last.globalIndices.push(action.index);
    } else {
      runs.push({
        frameId: route.frameId,
        plan: {
          snapshotId: route.frameSnapshotId,
          actions: [localAction],
        },
        globalIndices: [action.index],
      });
    }
  }

  return { runs, unroutedIndices };
}

/** splits a merged AutofillPlan by owning frame for rendering suggestion overlays. */
export function splitPlanByFrameForSuggestions(
  plan: AutofillPlan,
  routes: Map<number, FrameFieldRoute>,
): Map<number, AutofillPlan> {
  const byFrame = new Map<number, AutofillPlan>();
  for (const action of plan.actions) {
    const route = routes.get(action.index);
    if (!route) continue;
    let framePlan = byFrame.get(route.frameId);
    if (!framePlan) {
      framePlan = { snapshotId: route.frameSnapshotId, actions: [] };
      byFrame.set(route.frameId, framePlan);
    }
    framePlan.actions.push({ ...action, index: route.localIndex });
  }
  return byFrame;
}
