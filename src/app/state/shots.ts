// screenshots + optional indexed DOM snapshots: asking the worker for one,
// shrinking the image, and keeping the active set in sync.

import { useCallback, useRef, useState } from 'react';
import type { AutofillScope, DomSnapshot } from '~/shared/autofill';
import { t, type UiLanguage } from '~/shared/i18n';
import {
  base64Bytes,
  cropAndDownscale,
  downscale,
  downscaleAndAnnotate,
  parseDataUrl,
} from '~/shared/image';
import type { CaptureReply, CircleRect, RuntimeMessage } from '~/shared/protocol';
import { imagePart, type ImagePart } from '~/shared/types';

/** the spec's ceiling: five shots is plenty for one question. */
export const MAX_SHOTS = 5;
const MAX_UPLOADED_IMAGE_BYTES = 15 * 1024 * 1024;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('unreadable image file.'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('unreadable image file.'));
    reader.readAsDataURL(file);
  });
}

export interface Shot {
  id: string;
  /** the clean shrunken jpeg shown in the UI strip and lightbox. */
  dataUrl: string;
  base64: string;
  /** optional off-DOM Set-of-Mark annotated jpeg (numbered field badges) sent to vision models when autofill is active. */
  somBase64?: string;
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
  capture(options?: {
    includeSnapshot?: boolean;
    snapshotScope?: AutofillScope;
  }): Promise<Shot | null>;
  addCroppedShot(
    rawDataUrl: string,
    rect: CircleRect,
    options?: { snapshot?: DomSnapshot | null; snappedText?: string },
  ): Promise<Shot | null>;
  addImageFile(file: File): Promise<Shot | null>;
  remove(id: string): void;
  clear(): void;
  parts(override?: Shot[], options?: { useSom?: boolean }): ImagePart[];
  latestSnapshot(): DomSnapshot | null;
}

export function useShots(uiLanguage?: UiLanguage, initialShots?: Shot[]): ShotStore {
  const [shots, setShots] = useState<Shot[]>(() => {
    const seed = initialShots ? initialShots.slice(0, MAX_SHOTS) : [];
    for (const s of seed) {
      const m = /^shot-(\d+)$/.exec(s.id);
      if (m) counter = Math.max(counter, Number(m[1]));
    }
    return seed;
  });
  const [snapshot, setSnapshot] = useState<DomSnapshot | null>(() => {
    const seed = initialShots ? initialShots.slice(0, MAX_SHOTS) : [];
    return [...seed].reverse().find((item) => item.snapshot)?.snapshot ?? null;
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const langRef = useRef<UiLanguage | undefined>(uiLanguage);
  langRef.current = uiLanguage;

  // refs stay synchronous so auto-capture followed immediately by solve reads
  // the brand-new shot and DOM snapshot without waiting for a react render.
  const current = useRef<Shot[]>(shots);
  const currentSnapshot = useRef<DomSnapshot | null>(snapshot);

  const put = useCallback((next: Shot[]) => {
    current.current = next;
    setShots(next);
    const lastWithSnap = [...next].reverse().find((item) => item.snapshot)?.snapshot ?? null;
    currentSnapshot.current = lastWithSnap;
    setSnapshot(lastWithSnap);
  }, []);

  const capture = useCallback(
    async (options?: {
      includeSnapshot?: boolean;
      snapshotScope?: AutofillScope;
    }): Promise<Shot | null> => {
      setError(null);
      if (current.current.length >= MAX_SHOTS) {
        setError(t(langRef.current, 'shots.limit', { max: MAX_SHOTS }));
        return null;
      }

      setBusy(true);
      try {
        const reply = (await chrome.runtime.sendMessage({
          type: 'capture-tab',
          includeSnapshot: options?.includeSnapshot ?? true,
          ...(options?.snapshotScope ? { snapshotScope: options.snapshotScope } : {}),
        } satisfies RuntimeMessage)) as CaptureReply | undefined;

        if (!reply?.ok) {
          setError(reply?.error ?? t(langRef.current, 'shots.noReply'));
          return null;
        }

        const somFields =
          reply.snapshot?.fields.length && reply.snapshot.scope !== 'page'
            ? reply.snapshot.fields
            : [];
        const rendered = await downscaleAndAnnotate(reply.dataUrl, somFields, {
          includeClean: true,
        });
        const shrunk = rendered.clean;
        const parsed = parseDataUrl(shrunk);
        if (!parsed) {
          setError(t(langRef.current, 'shots.unreadable'));
          return null;
        }

        let somBase64: string | undefined;
        if (rendered.annotated && rendered.annotated !== shrunk) {
          const parsedSom = parseDataUrl(rendered.annotated);
          if (parsedSom?.base64) somBase64 = parsedSom.base64;
        }

        const shot: Shot = {
          id: `shot-${(counter += 1)}`,
          dataUrl: shrunk,
          base64: parsed.base64,
          ...(somBase64 ? { somBase64 } : {}),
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
        setError(t(langRef.current, 'shots.limit', { max: MAX_SHOTS }));
        return null;
      }
      setBusy(true);
      try {
        const cropped = await cropAndDownscale(rawDataUrl, rect);
        const parsed = parseDataUrl(cropped);
        if (!parsed) {
          setError(t(langRef.current, 'shots.unreadable'));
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

  const addImageFile = useCallback(
    async (file: File): Promise<Shot | null> => {
      setError(null);
      if (current.current.length >= MAX_SHOTS) {
        setError(t(langRef.current, 'shots.limit', { max: MAX_SHOTS }));
        return null;
      }
      if (file.size > MAX_UPLOADED_IMAGE_BYTES) {
        setError(t(langRef.current, 'solve.uploadTooLarge'));
        return null;
      }
      setBusy(true);
      try {
        const rawDataUrl = await readFileAsDataUrl(file);
        const shrunk = await downscale(rawDataUrl);
        const parsed = parseDataUrl(shrunk);
        if (!parsed) {
          setError(t(langRef.current, 'shots.unreadable'));
          return null;
        }
        const shot: Shot = {
          id: `shot-${(counter += 1)}`,
          dataUrl: shrunk,
          base64: parsed.base64,
          bytes: base64Bytes(parsed.base64),
          snapshot: null,
          cropped: true,
        };
        if (current.current.length < MAX_SHOTS) put([...current.current, shot]);
        return shot;
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : t(langRef.current, 'shots.unreadable'));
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
    (override?: Shot[], options?: { useSom?: boolean }) =>
      (override ?? current.current).map((shot) =>
        imagePart(
          options?.useSom && !shot.cropped && shot.somBase64 ? shot.somBase64 : shot.base64,
          'image/jpeg',
        ),
      ),
    [],
  );

  const latestSnapshot = useCallback(() => currentSnapshot.current, []);

  return {
    shots,
    snapshot,
    busy,
    error,
    capture,
    addCroppedShot,
    addImageFile,
    remove,
    clear,
    parts,
    latestSnapshot,
  };
}
