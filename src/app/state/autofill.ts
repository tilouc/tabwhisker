// manages active autofill suggestions, live border style sync, execution,
// page-side Tab acceptance updates, and 1-click Undo for solve and chat tabs.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  summarizeAutofillResult,
  type AutofillPlan,
  type AutofillResult,
  type UndoResult,
} from '~/shared/autofill';
import type { RuntimeMessage, SuggestionStyle } from '~/shared/protocol';
import type { Settings } from '~/shared/settings';

export interface AutofillController {
  plan: AutofillPlan | null;
  busy: boolean;
  status: string | null;
  statusTone: 'info' | 'good' | 'bad';
  canUndo: boolean;
  bordersTransparent: boolean;
  presentPlan(
    nextPlan: AutofillPlan | null,
    options?: { force?: boolean; focusFirst?: boolean },
  ): Promise<AutofillResult | null>;
  /** incrementally previews suggestions while streaming (suggest mode only, never auto-executes). */
  previewPlan(partialPlan: AutofillPlan | null, options?: { force?: boolean }): void;
  apply(overridePlan?: AutofillPlan): Promise<AutofillResult | null>;
  undo(): Promise<void>;
  dismiss(): void;
  reset(): void;
  toggleBordersTransparent(): void;
}

// solve and chat both stay mounted; track which controller currently owns the
// page-level overlay so sibling tabs never steal page-side Tab events or send
// redundant style updates.
let nextControllerId = 0;
let activeOwnerId: number | null = null;
const ownerClearCallbacks = new Map<number, () => void>();

function claimOwnership(id: number): void {
  if (activeOwnerId !== null && activeOwnerId !== id) {
    ownerClearCallbacks.get(activeOwnerId)?.();
  }
  activeOwnerId = id;
}

export function useAutofill(
  settings: Settings,
  updateSettings: (patch: Partial<Settings>) => void,
): AutofillController {
  const controllerId = useRef<number>(0);
  if (controllerId.current === 0) {
    controllerId.current = (nextControllerId += 1);
  }

  const [plan, setPlan] = useState<AutofillPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [statusTone, setStatusTone] = useState<'info' | 'good' | 'bad'>('info');
  const [undoStack, setUndoStack] = useState<string[]>([]);

  const planRef = useRef<AutofillPlan | null>(null);
  const previewSignature = useRef<string>('');
  const lastNonZeroOpacity = useRef<number>(
    settings.autofillOverlayOpacity > 0 ? settings.autofillOverlayOpacity : 0.85,
  );

  useEffect(() => {
    const id = controllerId.current;
    ownerClearCallbacks.set(id, () => {
      planRef.current = null;
      setPlan(null);
    });
    return () => {
      ownerClearCallbacks.delete(id);
      if (activeOwnerId === id) activeOwnerId = null;
    };
  }, []);

  useEffect(() => {
    if (settings.autofillOverlayOpacity > 0) {
      lastNonZeroOpacity.current = settings.autofillOverlayOpacity;
    }
  }, [settings.autofillOverlayOpacity]);

  const buildStyle = useCallback(
    (): SuggestionStyle => ({
      overlayOpacity: settings.autofillOverlayOpacity,
      tabToAccept: settings.autofillTabToAccept,
      accent: settings.accent,
      useCdpFallback: settings.trustedInputCdp,
      acceptShortcut: settings.shortcuts.acceptSuggestion,
      dismissShortcut: settings.shortcuts.dismissSuggestion,
    }),
    [
      settings.autofillOverlayOpacity,
      settings.autofillTabToAccept,
      settings.accent,
      settings.trustedInputCdp,
      settings.shortcuts.acceptSuggestion,
      settings.shortcuts.dismissSuggestion,
    ],
  );

  // keep active suggestion borders synchronized when the user tweaks opacity, accent, or Tab toggle.
  useEffect(() => {
    if (activeOwnerId !== controllerId.current || !planRef.current) return;
    chrome.runtime
      .sendMessage({
        type: 'update-suggestion-style',
        style: buildStyle(),
      } satisfies RuntimeMessage)
      .catch(() => {});
  }, [buildStyle]);

  // listen for page-side Tab acceptance or Esc dismissal coming from the content script.
  useEffect(() => {
    const id = controllerId.current;
    const onMessage = (message: RuntimeMessage): undefined => {
      if (activeOwnerId !== id || !planRef.current) return undefined;

      if (message.type === 'autofill-applied') {
        planRef.current = message.remainingPlan;
        setPlan(message.remainingPlan);
        if (message.result.applyId) {
          const appliedId = message.result.applyId;
          setUndoStack((current) => [...current.slice(-4), appliedId]);
        }
        const summary = summarizeAutofillResult(message.result);
        setStatus(
          message.remainingPlan
            ? `${summary} · ${message.remainingPlan.actions.length} left (tab)`
            : summary,
        );
        const hasValidationErr = Boolean(message.result.verification?.validationErrors?.length);
        setStatusTone(message.result.appliedCount > 0 && !hasValidationErr ? 'good' : 'bad');
      } else if (message.type === 'suggestions-dismissed') {
        planRef.current = null;
        setPlan(null);
      }
      return undefined;
    };
    chrome.runtime.onMessage.addListener(onMessage);
    return () => chrome.runtime.onMessage.removeListener(onMessage);
  }, []);

  const apply = useCallback(
    async (overridePlan?: AutofillPlan): Promise<AutofillResult | null> => {
      const target = overridePlan ?? planRef.current;
      if (!target || !target.actions.length) return null;

      claimOwnership(controllerId.current);
      setBusy(true);
      try {
        const result = (await chrome.runtime.sendMessage({
          type: 'apply-autofill',
          plan: target,
          useCdpFallback: settings.trustedInputCdp,
        } satisfies RuntimeMessage)) as AutofillResult | undefined;

        if (!result) {
          setStatus('could not reach the page to autofill.');
          setStatusTone('bad');
          return null;
        }

        planRef.current = null;
        setPlan(null);
        if (result.applyId) {
          const appliedId = result.applyId;
          setUndoStack((current) => [...current.slice(-4), appliedId]);
        }
        const hasValidationErr = Boolean(result.verification?.validationErrors?.length);
        setStatus(summarizeAutofillResult(result));
        setStatusTone(result.appliedCount > 0 && !hasValidationErr ? 'good' : 'bad');
        return result;
      } catch (failure) {
        setStatus(failure instanceof Error ? failure.message : 'autofill failed.');
        setStatusTone('bad');
        return null;
      } finally {
        setBusy(false);
      }
    },
    [settings.trustedInputCdp],
  );

  const previewPlan = useCallback(
    (partialPlan: AutofillPlan | null, options?: { force?: boolean }): void => {
      if (!partialPlan || !partialPlan.actions.length) return;
      if (settings.autofillMode === 'auto') return;
      if (settings.autofillMode === 'off' && !options?.force) return;

      const sig = `${partialPlan.snapshotId}:${partialPlan.actions
        .map((a) => `${a.index}:${a.op}:${a.value ?? ''}`)
        .join('|')}`;
      if (sig === previewSignature.current) return;
      previewSignature.current = sig;

      claimOwnership(controllerId.current);
      planRef.current = partialPlan;
      setPlan(partialPlan);
      chrome.runtime
        .sendMessage({
          type: 'set-suggestions',
          plan: partialPlan,
          style: buildStyle(),
          focusFirst: false,
        } satisfies RuntimeMessage)
        .catch(() => {});
    },
    [buildStyle, settings.autofillMode],
  );

  const presentPlan = useCallback(
    async (
      nextPlan: AutofillPlan | null,
      options?: { force?: boolean; focusFirst?: boolean },
    ): Promise<AutofillResult | null> => {
      setStatus(null);
      setUndoStack([]);
      previewSignature.current = '';

      const suppressed = settings.autofillMode === 'off' && !options?.force;
      if (!nextPlan || !nextPlan.actions.length || suppressed) {
        planRef.current = null;
        setPlan(null);
        if (activeOwnerId === controllerId.current) {
          chrome.runtime
            .sendMessage({ type: 'clear-suggestions' } satisfies RuntimeMessage)
            .catch(() => {});
        }
        return null;
      }

      claimOwnership(controllerId.current);

      if (settings.autofillMode === 'auto') {
        planRef.current = nextPlan;
        setPlan(nextPlan);
        return apply(nextPlan);
      }

      planRef.current = nextPlan;
      setPlan(nextPlan);
      chrome.runtime
        .sendMessage({
          type: 'set-suggestions',
          plan: nextPlan,
          style: buildStyle(),
          focusFirst: options?.focusFirst === true,
        } satisfies RuntimeMessage)
        .catch(() => {});
      return null;
    },
    [apply, buildStyle, settings.autofillMode],
  );

  const undo = useCallback(async (): Promise<void> => {
    const latestId = undoStack[undoStack.length - 1];
    if (!latestId) return;
    setBusy(true);
    try {
      const reply = (await chrome.runtime.sendMessage({
        type: 'undo-autofill',
        applyId: latestId,
      } satisfies RuntimeMessage)) as UndoResult | undefined;

      setUndoStack((current) => current.slice(0, -1));
      if (reply?.ok) {
        setStatus(
          `undid ${reply.restoredCount} field${reply.restoredCount === 1 ? '' : 's'}.`,
        );
        setStatusTone('info');
      } else {
        setStatus(reply?.error ?? 'could not undo.');
        setStatusTone('bad');
      }
    } finally {
      setBusy(false);
    }
  }, [undoStack]);

  const dismiss = useCallback(() => {
    planRef.current = null;
    setPlan(null);
    if (activeOwnerId === controllerId.current) {
      chrome.runtime
        .sendMessage({ type: 'clear-suggestions' } satisfies RuntimeMessage)
        .catch(() => {});
    }
  }, []);

  const reset = useCallback(() => {
    planRef.current = null;
    previewSignature.current = '';
    setPlan(null);
    setStatus(null);
    setUndoStack([]);
    if (activeOwnerId === controllerId.current) {
      chrome.runtime
        .sendMessage({ type: 'clear-suggestions' } satisfies RuntimeMessage)
        .catch(() => {});
    }
  }, []);

  const toggleBordersTransparent = useCallback(() => {
    if (settings.autofillOverlayOpacity > 0) {
      lastNonZeroOpacity.current = settings.autofillOverlayOpacity;
      updateSettings({ autofillOverlayOpacity: 0 });
    } else {
      updateSettings({ autofillOverlayOpacity: lastNonZeroOpacity.current || 0.85 });
    }
  }, [settings.autofillOverlayOpacity, updateSettings]);

  return {
    plan,
    busy,
    status,
    statusTone,
    canUndo: undoStack.length > 0,
    bordersTransparent: settings.autofillOverlayOpacity === 0,
    presentPlan,
    previewPlan,
    apply,
    undo,
    dismiss,
    reset,
    toggleBordersTransparent,
  };
}
