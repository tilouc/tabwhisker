// the one entry point the ui uses: pick an adapter, run it, and turn whatever
// goes wrong into an `error` event instead of a thrown exception, so a failed
// request renders in the window like any other outcome.

import { PROVIDER_LABELS } from './models';
import type { ProviderId, Request, StreamEvent } from '~/shared/types';

/** generous enough for a long code answer, short of the endpoint's ceiling. */
export const MAX_TOKENS = 16_000;

/**
 * the adapters load on demand. only one provider is ever in use, and the
 * anthropic sdk is by far the largest thing in the extension — keeping it out
 * of the initial bundle is what lets the window paint immediately.
 */
const ADAPTERS: Record<ProviderId, () => Promise<(request: Request) => AsyncGenerator<StreamEvent>>> =
  {
    anthropic: () => import('./anthropic').then((module) => module.streamAnthropic),
    openai: () => import('./openai').then((module) => module.streamOpenai),
    google: () => import('./google').then((module) => module.streamGoogle),
  };

/** an aborted request is the user's doing, not a failure to report. */
export function isAbort(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'AbortError') return true;
  return (
    typeof error === 'object' &&
    error !== null &&
    ((error as { name?: string }).name === 'AbortError' ||
      (error as { name?: string }).name === 'APIUserAbortError')
  );
}

export function describeError(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === 'string' && error.trim()) return error.trim();
  return 'the request failed for an unknown reason.';
}

export async function* runStream(request: Request): AsyncGenerator<StreamEvent> {
  if (!request.apiKey.trim()) {
    yield {
      type: 'error',
      message: `no api key for ${PROVIDER_LABELS[request.provider]} yet — add one in settings.`,
    };
    return;
  }
  if (!request.model.trim()) {
    yield { type: 'error', message: 'no model id set — pick one in settings.' };
    return;
  }

  try {
    const adapter = await ADAPTERS[request.provider]();
    yield* adapter(request);
  } catch (error) {
    if (isAbort(error)) {
      yield { type: 'done', stopReason: 'aborted' };
      return;
    }
    yield { type: 'error', message: describeError(error) };
  }
}

export interface VerifyResult {
  ok: boolean;
  message: string;
}

/**
 * the pre-save check behind the "verify" button in settings. every provider's
 * check is a metadata read, so it costs nothing and still catches a model id
 * the key cannot reach.
 */
export async function verifyKey(
  provider: ProviderId,
  model: string,
  key: string,
  signal?: AbortSignal,
): Promise<VerifyResult> {
  if (!key.trim()) return { ok: false, message: 'enter a key first.' };
  if (!model.trim()) return { ok: false, message: 'enter a model id first.' };

  try {
    if (provider === 'anthropic') {
      await (await import('./anthropic')).verifyAnthropic(model, key, signal);
    } else if (provider === 'openai') {
      await (await import('./openai')).verifyOpenai(model, key, signal);
    } else {
      await (await import('./google')).verifyGoogle(model, key, signal);
    }
    return { ok: true, message: `key works, and ${model.trim()} is reachable.` };
  } catch (error) {
    if (isAbort(error)) return { ok: false, message: 'verification cancelled.' };
    return { ok: false, message: describeError(error) };
  }
}
