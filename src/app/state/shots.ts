// screenshots + optional indexed DOM snapshots: asking the worker for one,
// shrinking the image, and keeping the active set in sync.

import { useCallback, useRef, useState } from 'react';
import type { DomSnapshot } from '~/shared/autofill';
import { base64Bytes, cropAndDownscale, downscale, parseDataUrl } from '~/shared/image';
import type { CaptureReply, CircleRect, RuntimeMessage } from '~/shared/protocol';
import { imagePart, type ImagePart } from '~/shared/types';

/** the spec's ceiling: five shots is plenty for one question. */
export const MAX_SHOTS = 5;

export interface Shot {
  id: string;
  /** the shrunken jpeg, shown in the strip and sent to the model. */
  dataUrl: string;
  base64: string;
  bytes: number;
  /** interactive fields captured alongside this screenshot, when available. */
  snapshot?: DomSnapshot | null;
  /** true when this shot came from Circle-to-Select (cropped region, not full viewport). */
  cropped?: boolean;
  /** clean DOM text extracted from the snapped Circle-to-Select element. */
  snappedText?: string;
}

let counter = 0;

export interface ShotStore {
  shots: Shot[];
  snapshot: DomSnapshot | null;
  busy: boolean;
  error: string | null;
  capture(options?: { includeSnapshot?: boolean }): Promise<Shot | null>;
  addCroppedShot(
    rawDataUrl: string,
    rect: CircleRect,
    options?: { snapshot?: DomSnapshot | null; snappedText?: string },
  ): Promise<Shot | null>;
  remove(id: string): void;
  clear(): void;
  parts(override?: Shot[]): ImagePart[];
  latestSnapshot(): DomSnapshot | null;
}

export function useShots(): ShotStore {
  const [shots, setShots] = useState<Shot[]>([]);
  const [snapshot, setSnapshot] = useState<DomSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // refs stay synchronous so auto-capture followed immediately by solve reads
  // the brand-new shot and DOM snapshot without waiting for a react render.
  const current = useRef<Shot[]>([]);
  const currentSnapshot = useRef<DomSnapshot | null>(null);

  const put = useCallback((next: Shot[]) => {
    current.current = next;
    setShots(next);
    const lastWithSnap = [...next].reverse().find((item) => item.snapshot)?.snapshot ?? null;
    currentSnapshot.current = lastWithSnap;
    setSnapshot(lastWithSnap);
  }, []);

  const capture = useCallback(
    async (options?: { includeSnapshot?: boolean }): Promise<Shot | null> => {
      setError(null);
      if (current.current.length >= MAX_SHOTS) {
        setError(`that is already ${MAX_SHOTS} screenshots — remove one first.`);
        return null;
      }

      setBusy(true);
      try {
        const reply = (await chrome.runtime.sendMessage({
          type: 'capture-tab',
          includeSnapshot: options?.includeSnapshot ?? true,
        } satisfies RuntimeMessage)) as CaptureReply | undefined;

        if (!reply?.ok) {
          setError(reply?.error ?? 'the screenshot did not come back.');
          return null;
        }

        const shrunk = await downscale(reply.dataUrl);
        const parsed = parseDataUrl(shrunk);
        if (!parsed) {
          setError('the screenshot could not be read.');
          return null;
        }

        const shot: Shot = {
          id: `shot-${(counter += 1)}`,
          dataUrl: shrunk,
          base64: parsed.base64,
          bytes: base64Bytes(parsed.base64),
          snapshot: reply.snapshot ?? null,
        };
        if (current.current.length < MAX_SHOTS) put([...current.current, shot]);
        return shot;
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : 'the screenshot failed.');
        return null;
      } finally {
        setBusy(false);
      }
    },
    [put],
  );

  const addCroppedShot = useCallback(
    async (
      rawDataUrl: string,
      rect: CircleRect,
      options?: { snapshot?: DomSnapshot | null; snappedText?: string },
    ): Promise<Shot | null> => {
      setError(null);
      if (current.current.length >= MAX_SHOTS) {
        setError(`that is already ${MAX_SHOTS} screenshots — remove one first.`);
        return null;
      }
      setBusy(true);
      try {
        const cropped = await cropAndDownscale(rawDataUrl, rect);
        const parsed = parseDataUrl(cropped);
        if (!parsed) {
          setError('the cropped selection could not be read.');
          return null;
        }
        const shot: Shot = {
          id: `shot-${(counter += 1)}`,
          dataUrl: cropped,
          base64: parsed.base64,
          bytes: base64Bytes(parsed.base64),
          snapshot: options?.snapshot ?? null,
          cropped: true,
          ...(options?.snappedText ? { snappedText: options.snappedText } : {}),
        };
        if (current.current.length < MAX_SHOTS) put([...current.current, shot]);
        return shot;
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : 'could not crop selection.');
        return null;
      } finally {
        setBusy(false);
      }
    },
    [put],
  );

  const remove = useCallback(
    (id: string) => {
      put(current.current.filter((shot) => shot.id !== id));
    },
    [put],
  );

  const clear = useCallback(() => {
    put([]);
    setError(null);
  }, [put]);

  const parts = useCallback(
    (override?: Shot[]) =>
      (override ?? current.current).map((shot) => imagePart(shot.base64, 'image/jpeg')),
    [],
  );

  const latestSnapshot = useCallback(() => currentSnapshot.current, []);

  return { shots, snapshot, busy, error, capture, addCroppedShot, remove, clear, parts, latestSnapshot };
}
