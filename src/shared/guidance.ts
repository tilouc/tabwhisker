// pure spatial guidance tag parsing ([POINT], [RECT]), tap-friendly
// <NEXT_ACTIONS> parsing, anti-leak streaming tag stripping, and OpenClicky-
// inspired Circle-to-Select DOM snap geometry scoring. zero DOM/chrome deps.

import { stripStreamingAutofill } from './autofill';

export type GuidanceMark =
  | { kind: 'point'; x: number; y: number; label?: string }
  | { kind: 'rect'; x1: number; y1: number; x2: number; y2: number; label?: string };

export interface ExtractedGuidance {
  displayText: string;
  marks: GuidanceMark[];
  nextActions: string[];
}

export interface SnapRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface CircleSnapMeta {
  viewportWidth: number;
  viewportHeight: number;
  semanticBoost?: number;
}

const MAX_MARKS = 12;
const MAX_NEXT_ACTIONS = 3;

const POINT_TAG_RE = /\[POINT\s+(-?\d+(?:\.\d+)?)\s*[, ]+\s*(-?\d+(?:\.\d+)?)(?:\s+"([^"\n]{1,60})")?\s*\]/gi;
const RECT_TAG_RE =
  /\[RECT\s+(-?\d+(?:\.\d+)?)\s*[, ]+\s*(-?\d+(?:\.\d+)?)\s*[, ]+\s*(-?\d+(?:\.\d+)?)\s*[, ]+\s*(-?\d+(?:\.\d+)?)(?:\s+"([^"\n]{1,60})")?\s*\]/gi;
const NEXT_ACTIONS_RE = /\s*<NEXT_ACTIONS>\s*([\s\S]*?)\s*<\/NEXT_ACTIONS>\s*/gi;

const OPEN_NEXT_TAG = '<NEXT_ACTIONS>';
const PARTIAL_BRACKET_PREFIXES = ['[POINT', '[RECT', '[SCRIBBLE'];

function clampCoord(raw: number): number {
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(1000, Math.round(raw)));
}

/**
 * removes complete and half-streamed control tags (<AUTOFILL>, <NEXT_ACTIONS>,
 * [POINT ...], [RECT ...]) so raw machine syntax never flickers in the UI.
 */
export function stripStreamingTags(rawText: string): string {
  if (!rawText) return '';

  let cleaned = stripStreamingAutofill(rawText);
  cleaned = cleaned.replace(NEXT_ACTIONS_RE, '\n');
  cleaned = cleaned.replace(POINT_TAG_RE, '');
  cleaned = cleaned.replace(RECT_TAG_RE, '');

  // strip an unclosed <NEXT_ACTIONS> block still streaming in
  const upper = cleaned.toUpperCase();
  const openNext = upper.lastIndexOf(OPEN_NEXT_TAG);
  if (openNext !== -1) {
    cleaned = cleaned.slice(0, openNext);
  } else {
    const lastLt = cleaned.lastIndexOf('<');
    if (lastLt !== -1) {
      const frag = cleaned.slice(lastLt);
      if (!frag.includes('>') && OPEN_NEXT_TAG.startsWith(frag.toUpperCase())) {
        cleaned = cleaned.slice(0, lastLt);
      }
    }
  }

  // strip any half-streamed trailing `[POINT ...` or `[RECT ...` tag
  const lastBracket = cleaned.lastIndexOf('[');
  if (lastBracket !== -1) {
    const frag = cleaned.slice(lastBracket);
    if (!frag.includes(']')) {
      const upperFrag = frag.toUpperCase();
      const matchesPrefix = PARTIAL_BRACKET_PREFIXES.some(
        (prefix) => prefix.startsWith(upperFrag) || upperFrag.startsWith(`${prefix} `) || upperFrag === prefix,
      );
      if (matchesPrefix) {
        cleaned = cleaned.slice(0, lastBracket);
      }
    }
  }

  return cleaned.replace(/\n{3,}/g, '\n\n').trimEnd();
}

/** extracts complete [POINT] and [RECT] spatial marks from raw or streaming model text. */
export function extractGuidanceMarks(rawText: string): GuidanceMark[] {
  if (!rawText) return [];
  const marks: GuidanceMark[] = [];

  POINT_TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = POINT_TAG_RE.exec(rawText)) !== null && marks.length < MAX_MARKS) {
    const x = clampCoord(Number.parseFloat(match[1]!));
    const y = clampCoord(Number.parseFloat(match[2]!));
    const label = match[3]?.replace(/\s+/g, ' ').trim();
    marks.push(label ? { kind: 'point', x, y, label } : { kind: 'point', x, y });
  }

  RECT_TAG_RE.lastIndex = 0;
  while ((match = RECT_TAG_RE.exec(rawText)) !== null && marks.length < MAX_MARKS) {
    const rawX1 = clampCoord(Number.parseFloat(match[1]!));
    const rawY1 = clampCoord(Number.parseFloat(match[2]!));
    const rawX2 = clampCoord(Number.parseFloat(match[3]!));
    const rawY2 = clampCoord(Number.parseFloat(match[4]!));
    const x1 = Math.min(rawX1, rawX2);
    const y1 = Math.min(rawY1, rawY2);
    const x2 = Math.max(rawX1, rawX2);
    const y2 = Math.max(rawY1, rawY2);
    if (x2 - x1 < 4 || y2 - y1 < 4) continue;
    const label = match[5]?.replace(/\s+/g, ' ').trim();
    marks.push(label ? { kind: 'rect', x1, y1, x2, y2, label } : { kind: 'rect', x1, y1, x2, y2 });
  }

  return marks;
}

/** extracts tap-friendly <NEXT_ACTIONS> follow-up chips (up to 3, lowercase, <= 42 chars). */
export function extractNextActions(rawText: string): string[] {
  if (!rawText) return [];
  let payload: string | null = null;
  NEXT_ACTIONS_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = NEXT_ACTIONS_RE.exec(rawText)) !== null) {
    payload = match[1] ?? null;
  }
  if (!payload) return [];

  try {
    const unfenced = payload
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, '')
      .trim();
    const parsed: unknown = JSON.parse(unfenced);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const clean = item.replace(/\s+/g, ' ').trim().toLowerCase().slice(0, 42);
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
      if (out.length >= MAX_NEXT_ACTIONS) break;
    }
    return out;
  } catch {
    return [];
  }
}

/** full extraction of display text, spatial guidance marks, and follow-up chips. */
export function extractGuidance(rawText: string): ExtractedGuidance {
  return {
    displayText: stripStreamingTags(rawText).trim(),
    marks: extractGuidanceMarks(rawText),
    nextActions: extractNextActions(rawText),
  };
}

/**
 * OpenClicky-inspired Circle-to-Select DOM snap scoring formula:
 * `0.55 * coverageEl + 0.25 * coverageLasso + 0.18 * centerInside + semanticBoost - bigContainerPenalty`
 */
export function scoreCircleSnapCandidate(
  elRect: SnapRect,
  lassoBox: SnapRect,
  meta: CircleSnapMeta,
): number {
  if (elRect.width < 12 || elRect.height < 12) return 0;
  if (lassoBox.width < 12 || lassoBox.height < 12) return 0;

  const vw = Math.max(1, meta.viewportWidth);
  const vh = Math.max(1, meta.viewportHeight);
  const viewportArea = vw * vh;
  const elArea = elRect.width * elRect.height;
  const lassoArea = lassoBox.width * lassoBox.height;

  // reject full-page wrappers
  if (elArea > viewportArea * 0.72) return 0;

  const overlapW = Math.max(0, Math.min(elRect.right, lassoBox.right) - Math.max(elRect.left, lassoBox.left));
  const overlapH = Math.max(0, Math.min(elRect.bottom, lassoBox.bottom) - Math.max(elRect.top, lassoBox.top));
  const overlapArea = overlapW * overlapH;
  if (overlapArea <= 0) return 0;

  const coverageEl = overlapArea / elArea;
  const coverageLasso = overlapArea / lassoArea;

  const lassoCx = lassoBox.left + lassoBox.width / 2;
  const lassoCy = lassoBox.top + lassoBox.height / 2;
  const centerInside =
    lassoCx >= elRect.left &&
    lassoCx <= elRect.right &&
    lassoCy >= elRect.top &&
    lassoCy <= elRect.bottom
      ? 1
      : 0;

  let score = 0.55 * coverageEl + 0.25 * coverageLasso + 0.18 * centerInside;
  if (typeof meta.semanticBoost === 'number') score += meta.semanticBoost;
  if (elArea > viewportArea * 0.42) score -= 0.28;

  return Math.max(0, Math.min(1, Number(score.toFixed(3))));
}
