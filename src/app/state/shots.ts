// screenshots: asking the worker for one, shrinking it, and keeping the set.

import { useCallback, useRef, useState } from 'react';
import { base64Bytes, downscale, parseDataUrl } from '~/shared/image';
import type { CaptureReply, RuntimeMessage } from '~/shared/protocol';
import { imagePart, type ImagePart } from '~/shared/types';

/** the spec's ceiling: five shots is plenty for one question. */
export const MAX_SHOTS = 5;

export interface Shot {
  id: string;
  /** the shrunken jpeg, shown in the strip and sent to the model. */
  dataUrl: string;
  base64: string;
  bytes: number;
}

let counter = 0;

export interface ShotStore {
  shots: Shot[];
  busy: boolean;
  error: string | null;
  capture(): Promise<Shot | null>;
  remove(id: string): void;
  clear(): void;
  parts(): ImagePart[];
}

export function useShots(): ShotStore {
  const [shots, setShots] = useState<Shot[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // the list is mirrored in a ref because the capture button needs to know how
  // many shots there are *now*, and a state updater does not run synchronously.
  const current = useRef<Shot[]>([]);
  const put = useCallback((next: Shot[]) => {
    current.current = next;
    setShots(next);
  }, []);

  const capture = useCallback(async (): Promise<Shot | null> => {
    setError(null);
    if (current.current.length >= MAX_SHOTS) {
      setError(`that is already ${MAX_SHOTS} screenshots — remove one first.`);
      return null;
    }

    setBusy(true);
    try {
      const reply = (await chrome.runtime.sendMessage({
        type: 'capture-tab',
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
      };
      if (current.current.length < MAX_SHOTS) put([...current.current, shot]);
      return shot;
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'the screenshot failed.');
      return null;
    } finally {
      setBusy(false);
    }
  }, [put]);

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
    () => shots.map((shot) => imagePart(shot.base64, 'image/jpeg')),
    [shots],
  );

  return { shots, busy, error, capture, remove, clear, parts };
}
