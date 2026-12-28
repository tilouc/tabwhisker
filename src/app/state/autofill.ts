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
import { DEFAULT_OVERLAY_OPACITY, type Settings } from '~/shared/settings';

export interface AutofillController {
  plan: AutofillPlan | null;
  source: 'memory' | 'ai' | undefined;
  unknownCount: number;
  busy: boolean;
  status: string | null;
  statusTone: 'info' | 'good' | 'bad';
  canUndo: boolean;
  presentPlan(
    nextPlan: AutofillPlan | null,
    options?: {
      force?: boolean;
      focusFirst?: boolean;
      source?: 'memory' | 'ai';
      status?: string | null;
      statusTone?: 'info' | 'good' | 'bad';
      unknownCount?: number;
    },
  ): Promise<AutofillResult | null>;
  previewPlan(
    partialPlan: AutofillPlan | null,
    options?: { force?: boolean; source?: 'memory' | 'ai' },
  ): void;
  showMessage(text: string, tone?: 'info' | 'good' | 'bad', unknownCount?: number): void;
  apply(overridePlan?: AutofillPlan): Promise<AutofillResult | null>;
  undo(): Promise<void>;
  dismiss(): void;
  reset(): void;
}

let nextControllerId = 0;
let activeOwnerId: number | null = null;
const ownerClearCallbacks = new Map<number, () => void>();

function claimOwnership(id: number): void {
  if (activeOwnerId !== null && activeOwnerId !== id) {
    ownerClearCallbacks.get(activeOwnerId)?.();
  }
  activeOwnerId = id;
}

export function useAutofill(settings: Settings): AutofillController {
  const controllerId = useRef<number>(0);
  if (controllerId.current === 0) {
    controllerId.current = (nextControllerId += 1);
  }

  const [plan, setPlan] = useState<AutofillPlan | null>(null);
  const [source, setSource] = useState<'memory' | 'ai' | undefined>(undefined);
  const [unknownCount, setUnknownCount] = useState(0);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [statusTone, setStatusTone] = useState<'info' | 'good' | 'bad'>('info');
  const [undoStack, setUndoStack] = useState<string[]>([]);

  const planRef = useRef<AutofillPlan | null>(null);
  const sourceRef = useRef<'memory' | 'ai' | undefined>(undefined);
  const previewSignature = useRef<string>('');

  useEffect(() => {
    const id = controllerId.current;
    ownerClearCallbacks.set(id, () => {
      planRef.current = null;
      sourceRef.current = undefined;
      setPlan(null);
      setSource(undefined);
    });
    return () => {
      ownerClearCallbacks.delete(id);
      if (activeOwnerId === id) activeOwnerId = null;
    };
  }, []);

  const buildStyle = useCallback(
    (): SuggestionStyle => ({
      overlayOpacity: DEFAULT_OVERLAY_OPACITY,
      tabToAccept: true,
      accent: settings.accent,
      acceptShortcut: settings.shortcuts.acceptSuggestion,
      catActionShortcut: settings.shortcuts.catAction,
      editSuggestionShortcut: settings.shortcuts.editSuggestion,
      dismissShortcut: settings.shortcuts.dismissSuggestion,
    }),
    [
      settings.accent,
      settings.shortcuts.acceptSuggestion,
      settings.shortcuts.catAction,
      settings.shortcuts.editSuggestion,
      settings.shortcuts.dismissSuggestion,
    ],
  );

  useEffect(() => {
    if (activeOwnerId !== controllerId.current || !planRef.current) return;
    chrome.runtime
      .sendMessage({
        type: 'update-suggestion-style',
        style: buildStyle(),
      } satisfies RuntimeMessage)
      .catch(() => {});
  }, [buildStyle]);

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
        sourceRef.current = undefined;
        setPlan(null);
        setSource(undefined);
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
          ...(sourceRef.current ? { source: sourceRef.current } : {}),
        } satisfies RuntimeMessage)) as AutofillResult | undefined;

        if (!result) {
          setStatus('could not reach the page to autofill.');
          setStatusTone('bad');
          return null;
        }

        planRef.current = null;
        sourceRef.current = undefined;
        setPlan(null);
        setSource(undefined);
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
    [],
  );

  const previewPlan = useCallback(
    (
      partialPlan: AutofillPlan | null,
      options?: { force?: boolean; source?: 'memory' | 'ai' },
    ): void => {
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
      sourceRef.current = options?.source;
      setPlan(partialPlan);
      setSource(options?.source);
      chrome.runtime
        .sendMessage({
          type: 'set-suggestions',
          plan: partialPlan,
          style: buildStyle(),
          focusFirst: false,
          ...(options?.source ? { source: options.source } : {}),
        } satisfies RuntimeMessage)
        .catch(() => {});
    },
    [buildStyle, settings.autofillMode],
  );

  const showMessage = useCallback(
    (text: string, tone: 'info' | 'good' | 'bad' = 'info', nextUnknown = 0): void => {
      planRef.current = null;
      sourceRef.current = undefined;
      setPlan(null);
      setSource(undefined);
      setUnknownCount(nextUnknown);
      setStatus(text);
      setStatusTone(tone);
      if (activeOwnerId === controllerId.current) {
        chrome.runtime
          .sendMessage({ type: 'clear-suggestions' } satisfies RuntimeMessage)
          .catch(() => {});
      }
    },
    [],
  );

  const presentPlan = useCallback(
    async (
      nextPlan: AutofillPlan | null,
      options?: {
        force?: boolean;
        focusFirst?: boolean;
        source?: 'memory' | 'ai';
        status?: string | null;
        statusTone?: 'info' | 'good' | 'bad';
        unknownCount?: number;
      },
    ): Promise<AutofillResult | null> => {
      setStatus(options?.status ?? null);
      setStatusTone(options?.statusTone ?? 'info');
      setUnknownCount(options?.unknownCount ?? 0);
      setUndoStack([]);
      previewSignature.current = '';

      const suppressed = settings.autofillMode === 'off' && !options?.force;
      if (!nextPlan || !nextPlan.actions.length || suppressed) {
        planRef.current = null;
        sourceRef.current = undefined;
        setPlan(null);
        setSource(undefined);
        if (activeOwnerId === controllerId.current) {
          chrome.runtime
            .sendMessage({ type: 'clear-suggestions' } satisfies RuntimeMessage)
            .catch(() => {});
        }
        return null;
      }

      claimOwnership(controllerId.current);
      sourceRef.current = options?.source;
      setSource(options?.source);

      if (settings.autofillMode === 'auto' && options?.source !== 'memory') {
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
          ...(options?.source ? { source: options.source } : {}),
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
    sourceRef.current = undefined;
    setPlan(null);
    setSource(undefined);
    setUnknownCount(0);
    if (activeOwnerId === controllerId.current) {
      chrome.runtime
        .sendMessage({ type: 'clear-suggestions' } satisfies RuntimeMessage)
        .catch(() => {});
    }
  }, []);

  const reset = useCallback(() => {
    planRef.current = null;
    sourceRef.current = undefined;
    previewSignature.current = '';
    setPlan(null);
    setSource(undefined);
    setUnknownCount(0);
    setStatus(null);
    setUndoStack([]);
    if (activeOwnerId === controllerId.current) {
      chrome.runtime
        .sendMessage({ type: 'clear-suggestions' } satisfies RuntimeMessage)
        .catch(() => {});
    }
  }, []);

  return {
    plan,
    source,
    unknownCount,
    busy,
    status,
    statusTone,
    canUndo: undoStack.length > 0,
    presentPlan,
    previewPlan,
    showMessage,
    apply,
    undo,
    dismiss,
    reset,
  };
}
