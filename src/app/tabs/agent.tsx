// the unified agent tab: combines autonomous multi-step browser control (blue
// screen borders, 17 browser tools, ask/auto safety cards, live steering,
// /slash shortcuts) with all direct page tools (solve, debug, full-page &
// viewport autofill, screenshot, circle-to-select, @tab picker, extract,
// in-place refine, and click/hold voice dictation) — powered by chrome's free
// built-in gemini nano by default or any configured byok provider.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent as ReactChangeEvent,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { AutofillBar } from '~/app/components/autofill-bar';
import {
  AnswerSkeleton,
  Button,
  Kbd,
  Note,
  Spinner,
  ThinkingDisclosure,
  UsageLine,
} from '~/app/components/bits';
import {
  IconBolt,
  IconBulb,
  IconCamera,
  IconCheck,
  IconClose,
  IconCopy,
  IconCrop,
  IconEdit,
  IconGlobe,
  IconList,
  IconMic,
  IconPlus,
  IconQueue,
  IconSend,
  IconTrash,
  IconUpload,
  IconWand,
} from '~/app/components/icons';
import Markdown, { preloadMarkdown } from '~/app/components/lazy-markdown';
import {
  AgentMessageList,
  AgentQueuedList,
  PendingPromptCard,
} from '~/app/components/agent-widgets';
import { ShotStrip } from '~/app/components/shots';
import { AttachedTabStrip, TabPickerMenuItem } from '~/app/components/tab-picker';
import {
  fetchLiveSnapshot,
  samePageUrl,
  toPersistedShots,
  triggerDownload,
} from '~/app/tabs/shared';
import { useAutofill } from '~/app/state/autofill';
import { useRun } from '~/app/state/run';
import { useSettings } from '~/app/state/settings';
import { useShots, type Shot } from '~/app/state/shots';
import { useVoiceInput } from '~/app/state/voice';
import { tryChromeRewriter, tryChromeSummarizer } from '~/llm/chrome-ai';
import { fastModelFor, modelFor, supportsEffort } from '~/llm/models';
import {
  AUTOFILL_FULL_PAGE_WITHOUT_NOTE,
  AUTOFILL_WITHOUT_NOTE,
  autofillPrompt,
  chatPrompt,
  SOLVE_WITHOUT_NOTE,
  solvePrompt,
  solveWithNote,
  withAttachedTabs,
  withFieldSnapshot,
} from '~/llm/prompts';
import { runStream } from '~/llm/stream';
import type {
  AgentPromptAnswer,
  AgentRunSnapshot,
} from '~/shared/agent-protocol';
import type { AgentMode } from '~/shared/agent-safety';
import {
  extractAutofillPlan,
  extractPartialAutofillPlan,
  formatAutofillPlanContext,
  summarizeAutofillResult,
  type AutofillScope,
  type DomSnapshot,
} from '~/shared/autofill';
import { extractGuidance, extractGuidanceMarks } from '~/shared/guidance';
import { t, UI_LANGUAGES } from '~/shared/i18n';
import {
  LAST_AUTOFILL_CONTEXT_KEY,
  type AckReply,
  type AgentLlmProxyReply,
  type AgentStateReply,
  type LastAutofillContext,
  type RuntimeMessage,
  type TabContext,
  type UiCommand,
} from '~/shared/protocol';
import { activeProfileText } from '~/shared/settings';
import { findPrice } from '~/shared/pricing';
import { formatShortcutDisplay } from '~/shared/shortcuts';
import { detectAbusiveUserPrompt } from '~/shared/site-guard';
import {
  emptySolveSession,
  patchTabSession,
  type SolveSessionState,
} from '~/shared/tab-session';
import { textPart, type Turn } from '~/shared/types';

export interface SolveHandle {
  run(command: UiCommand): void;
}

export interface AgentSeed {
  prompt: string;
  context?: string;
  autoSubmit?: boolean;
  nonce: number;
}

interface SolveEntry {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  modelText?: string;
  reasoning?: string;
  autofillSummary?: string;
}

interface UploadedFile {
  id: string;
  name: string;
  content: string;
}

const MAX_UPLOADED_FILES = 3;
const MAX_TEXT_FILE_BYTES = 1_000_000;
const MAX_TEXT_FILE_CHARS = 16_000;
const TEXT_UPLOAD_EXTENSIONS =
  /\.(txt|md|markdown|csv|tsv|json|xml|html|htm|css|js|jsx|ts|tsx|py|java|c|cpp|h|hpp|go|rs|sql|yaml|yml|log|sh)$/i;

function isTextUploadFile(file: File): boolean {
  return (
    file.type.startsWith('text/') ||
    /json|xml|javascript|typescript|yaml/i.test(file.type) ||
    TEXT_UPLOAD_EXTENSIONS.test(file.name)
  );
}

let nextSolveEntryId = 0;

export function AgentTab({
  active = true,
  tabId = null,
  seed,
  initialState,
  onThinkingChange,
  register,
}: {
  active?: boolean;
  tabId?: number | null;
  seed?: AgentSeed;
  initialState?: SolveSessionState;
  onThinkingChange?: (thinking: boolean) => void;
  register?(handle: SolveHandle | null): void;
}): JSX.Element {
  const { settings, keys, update } = useSettings();
  const lang = settings.uiLanguage;

  // Autonomous browser-agent state
  const [snapshot, setSnapshot] = useState<AgentRunSnapshot | null>(null);
  const [draft, setDraft] = useState(() => initialState?.note ?? '');
  const [agentError, setAgentError] = useState<string | null>(null);
  const [busyStart, setBusyStart] = useState(false);

  // Integrated Solve / Autofill / Screenshot / Circle state
  const shots = useShots(lang, initialState?.shots);
  const run = useRun();
  const autofill = useAutofill(settings, update);
  const [answer, setAnswer] = useState(() => initialState?.answer ?? '');
  const [entries, setEntries] = useState<SolveEntry[]>(() => {
    const initial = initialState?.entries ?? [];
    for (const item of initial) nextSolveEntryId = Math.max(nextSolveEntryId, item.id);
    return initial;
  });
  const [attachedTabs, setAttachedTabs] = useState<TabContext[]>(
    () => initialState?.attachedTabs ?? [],
  );
  const [uploadedFiles, setUploadedFiles] = useState<UploadedFile[]>([]);
  const [mode, setMode] = useState<'solve' | 'autofill' | 'debug' | 'extract'>(
    () => initialState?.mode ?? 'solve',
  );
  const [activeAutofillScope, setActiveAutofillScope] = useState<AutofillScope>(
    () => initialState?.activeAutofillScope ?? settings.autofillDefaultScope,
  );
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [circling, setCircling] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [webSearch, setWebSearch] = useState(false);
  const [summarizing, setSummarizing] = useState(false);
  const [rewriting, setRewriting] = useState(false);
  const [draggingFiles, setDraggingFiles] = useState(false);

  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const toolsAnchorRef = useRef<HTMLDivElement>(null);
  const initialSolveIdsRef = useRef<Set<number>>(
    new Set((initialState?.entries ?? []).map((entry) => entry.id)),
  );
  const initialAgentIdsRef = useRef<Set<string> | null>(null);
  const lastSeedNonceRef = useRef(0);
  const entriesRef = useRef<SolveEntry[]>(entries);
  entriesRef.current = entries;
  const lastMarksSig = useRef('');
  const hydratedContextAt = useRef(initialState?.hydratedAutofillAt ?? 0);
  const didMountStructuralRef = useRef(false);
  const didMountDraftRef = useRef(false);
  const proxyControllersRef = useRef<Set<AbortController>>(new Set());
  const sendSolveFollowUpRef = useRef<
    (
      overrideText?: string,
      options?: {
        overrideShots?: Shot[];
        visibleText?: string;
        promptText?: string;
        skipAutofill?: boolean;
        preserveComposer?: boolean;
      },
    ) => Promise<void>
  >(async () => {});

  const abortActiveProxies = useCallback(() => {
    for (const ctrl of proxyControllersRef.current) {
      ctrl.abort();
    }
    proxyControllersRef.current.clear();
  }, []);

  useEffect(() => () => abortActiveProxies(), [abortActiveProxies]);

  const agentMode: AgentMode = settings.agentMode;
  const model = modelFor(settings.models, settings.provider);
  const isAgentRunning = snapshot?.status === 'running';
  const isAwaitingUser = snapshot?.status === 'awaiting_user';
  const isAgentActive = Boolean(isAgentRunning || isAwaitingUser);
  const isSolveRunning = run.status === 'running';
  const isAnyRunning = isAgentActive || isSolveRunning;
  const liveSolveText = isSolveRunning ? run.text : '';
  const hasSolveThread = entries.length > 0;
  const hasSolveAnswer = Boolean(answer || liveSolveText || hasSolveThread);
  const queuedMessages = snapshot?.queuedMessages ?? [];
  const hasAgentHistory = Boolean(
    snapshot && (snapshot.messages.length > 0 || queuedMessages.length > 0),
  );
  const hasAnyContent = Boolean(hasAgentHistory || isAgentRunning || hasSolveAnswer);
  const hasClearable = Boolean(
    hasAnyContent ||
      draft.trim() ||
      shots.shots.length ||
      attachedTabs.length ||
      uploadedFiles.length ||
      autofill.plan ||
      autofill.canUndo,
  );
  const lastHighEffortRef = useRef<'high' | 'xhigh' | 'max'>(
    settings.effort === 'xhigh' || settings.effort === 'max' ? settings.effort : 'high',
  );
  if (settings.effort === 'high' || settings.effort === 'xhigh' || settings.effort === 'max') {
    lastHighEffortRef.current = settings.effort;
  }
  const canAdjustEffort = supportsEffort(settings.provider);
  const deepThinking =
    canAdjustEffort &&
    (settings.effort === 'high' || settings.effort === 'xhigh' || settings.effort === 'max');
  const toolBadgeCount =
    attachedTabs.length + uploadedFiles.length + (webSearch ? 1 : 0);

  useEffect(() => {
    if (!toolsOpen) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (!toolsAnchorRef.current?.contains(event.target as Node)) {
        setToolsOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setToolsOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [toolsOpen]);
  const effectiveUsage = snapshot?.usage ?? run.usage;
  const effectiveModel = snapshot?.usage ? snapshot.model : (run.model ?? model);
  const effectivePrice = snapshot?.usage
    ? findPrice(snapshot.provider ?? settings.provider, snapshot.model)
    : run.price;

  const { start: startRun, reset: resetRun, stop: stopRun, clearLive } = run;
  const {
    clear: clearShots,
    remove: removeShot,
    capture: captureShot,
    addCroppedShot,
    addImageFile,
    parts: shotParts,
    latestSnapshot,
  } = shots;

  const ingestFiles = useCallback(
    async (files: File[]) => {
      if (!files.length) return;
      setAgentError(null);
      let nextTextCount = uploadedFiles.length;
      const addedText: UploadedFile[] = [];

      for (const file of files) {
        if (file.type.startsWith('image/')) {
          await addImageFile(file);
          continue;
        }
        if (isTextUploadFile(file)) {
          if (nextTextCount >= MAX_UPLOADED_FILES) {
            setAgentError(t(lang, 'shots.limit', { max: MAX_UPLOADED_FILES }));
            break;
          }
          if (file.size > MAX_TEXT_FILE_BYTES) {
            setAgentError(t(lang, 'solve.uploadTooLarge'));
            continue;
          }
          const content = (await file.text().catch(() => '')).trim().slice(0, MAX_TEXT_FILE_CHARS);
          if (!content) continue;
          nextTextCount += 1;
          addedText.push({
            id: `file-${Date.now().toString(36)}-${nextTextCount}`,
            name: file.name,
            content,
          });
          continue;
        }
        setAgentError(t(lang, 'solve.uploadUnsupported'));
      }

      if (addedText.length > 0) {
        setUploadedFiles((curr) => [...curr, ...addedText].slice(0, MAX_UPLOADED_FILES));
      }
    },
    [addImageFile, lang, uploadedFiles.length],
  );

  const handleUploadFiles = useCallback(
    (event: ReactChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.currentTarget.files ?? []);
      event.currentTarget.value = '';
      if (!files.length) return;
      void ingestFiles(files);
    },
    [ingestFiles],
  );

  const handleComposerPaste = useCallback(
    (event: ReactClipboardEvent<HTMLTextAreaElement>) => {
      const items = Array.from(event.clipboardData?.items ?? []);
      const imageFiles = items
        .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
        .map((item) => item.getAsFile())
        .filter((file): file is File => file !== null);
      if (!imageFiles.length) return;
      event.preventDefault();
      void ingestFiles(imageFiles);
    },
    [ingestFiles],
  );

  const handlePanelDragOver = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (!event.dataTransfer?.types?.includes('Files')) return;
      event.preventDefault();
      if (!draggingFiles) setDraggingFiles(true);
    },
    [draggingFiles],
  );

  const handlePanelDragLeave = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDraggingFiles(false);
    }
  }, []);

  const handlePanelDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (!event.dataTransfer?.files?.length) return;
      event.preventDefault();
      setDraggingFiles(false);
      void ingestFiles(Array.from(event.dataTransfer.files));
    },
    [ingestFiles],
  );
  const activeProfile = activeProfileText(
    settings,
    snapshot?.activeUrl || latestSnapshot()?.url || undefined,
  );
  const {
    presentPlan,
    previewPlan,
    apply: applyAutofill,
    reset: resetAutofill,
  } = autofill;

  const voice = useVoiceInput({
    onTranscript: (text) => setDraft(text),
    onFinal: (text) => setDraft(text),
    getCurrentText: () => draft,
    lang: settings.replyLanguage,
    uiLanguage: lang,
  });

  const appendEntries = useCallback((...items: Omit<SolveEntry, 'id'>[]): SolveEntry[] => {
    const created = items.map((item) => ({ ...item, id: (nextSolveEntryId += 1) }));
    const next = [...entriesRef.current, ...created];
    entriesRef.current = next;
    setEntries(next);
    return created;
  }, []);

  const patchEntryModelText = useCallback((id: number, suffix: string) => {
    const next = entriesRef.current.map((entry) =>
      entry.id === id
        ? { ...entry, modelText: `${entry.modelText ?? entry.text}\n${suffix}` }
        : entry,
    );
    entriesRef.current = next;
    setEntries(next);
  }, []);

  // Preload Markdown renderer when active.
  useEffect(() => {
    if (active) preloadMarkdown();
  }, [active]);

  // Persist Solve/Autofill portion of this tab across reloads & same-tab navigations.
  const latestSessionRef = useRef<() => SolveSessionState>(() => emptySolveSession());
  latestSessionRef.current = () => ({
    entries: entriesRef.current,
    answer: isSolveRunning && run.text.trim() ? run.text : answer,
    note: draft,
    mode,
    activeAutofillScope,
    extractFormat: 'markdown',
    nextActions: [],
    attachedTabs,
    shots: toPersistedShots(shots.shots),
    hydratedAutofillAt: hydratedContextAt.current,
  });

  useEffect(() => {
    if (!didMountStructuralRef.current) {
      didMountStructuralRef.current = true;
      return;
    }
    void patchTabSession(tabId, { solve: latestSessionRef.current() });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabId, entries, answer, mode, activeAutofillScope, attachedTabs, shots.shots]);

  useEffect(() => {
    if (!didMountDraftRef.current) {
      didMountDraftRef.current = true;
      return;
    }
    const timer = window.setTimeout(() => {
      void patchTabSession(tabId, { solve: { note: draft } });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [tabId, draft]);

  useEffect(() => {
    const flush = (): void => {
      void patchTabSession(tabId, { solve: latestSessionRef.current() });
    };
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, [tabId]);

  // Hydrate live autonomous agent run state from the service worker.
  useEffect(() => {
    let alive = true;
    void chrome.runtime
      .sendMessage({ type: 'agent-state' } satisfies RuntimeMessage)
      .then((reply) => {
        if (!alive) return;
        const parsed = reply as AgentStateReply | undefined;
        if (parsed?.ok && parsed.snapshot) {
          if (initialAgentIdsRef.current === null) {
            initialAgentIdsRef.current = new Set(parsed.snapshot.messages.map((m) => m.id));
          }
          setSnapshot(parsed.snapshot);
        } else if (initialAgentIdsRef.current === null) {
          initialAgentIdsRef.current = new Set();
        }
      })
      .catch(() => {
        if (initialAgentIdsRef.current === null) {
          initialAgentIdsRef.current = new Set();
        }
      });
    return () => {
      alive = false;
    };
  }, [tabId]);

  // Listen to worker broadcasts: live agent updates, file downloads, Chrome AI proxy, circle-to-select.
  useEffect(() => {
    const onMessage = (
      rawMessage: unknown,
      _sender: chrome.runtime.MessageSender,
      sendResponse: (response: unknown) => void,
    ): boolean | undefined => {
      if (!rawMessage || typeof rawMessage !== 'object') return undefined;
      const message = rawMessage as RuntimeMessage;

      if (message.type === 'circle-cancelled') {
        setCircling(false);
        return undefined;
      }

      if (message.type === 'circle-captured' && active) {
        setCircling(false);
        if (message.action === 'csv' && message.csvText) {
          const csv = message.csvText;
          const userLabel = t(lang, 'agent.cropCsvAction');
          const assistantReply = `\`\`\`csv\n${csv}\n\`\`\`\n\n${t(lang, 'agent.cropCsvDownloaded')}`;
          appendEntries(
            { role: 'user', text: userLabel, modelText: userLabel },
            { role: 'assistant', text: assistantReply, modelText: assistantReply },
          );
          setAnswer(assistantReply);
          void navigator.clipboard?.writeText?.(csv).catch(() => {});
          triggerDownload(
            `tabwhisker-table-${Date.now().toString(36)}.csv`,
            csv,
            'text/csv;charset=utf-8',
          );
          return undefined;
        }
        void addCroppedShot(message.dataUrl, message.rect, {
          snapshot: message.snapshot ?? null,
          ...(message.snappedText ? { snappedText: message.snappedText } : {}),
        }).then((added) => {
          if (!added || isAnyRunning) return;
          if (message.action === 'csv') {
            void sendSolveFollowUpRef.current(undefined, {
              overrideShots: [added],
              skipAutofill: true,
              visibleText: t(lang, 'agent.cropCsvAction'),
              promptText:
                'Extract the data or table shown in this selection as RFC-4180 CSV. Output a single ```csv code block with headers on the first row and no extra prose. If there is no tabular data, briefly say so.',
            });
          } else if (message.action === 'translate') {
            const targetLanguage =
              settings.replyLanguage !== 'auto'
                ? settings.replyLanguage
                : (UI_LANGUAGES.find((entry) => entry.id === lang)?.label ?? lang);
            void sendSolveFollowUpRef.current(undefined, {
              overrideShots: [added],
              skipAutofill: true,
              visibleText: t(lang, 'agent.cropTranslateAction'),
              promptText: `Translate all visible text in this selection into ${targetLanguage}. Preserve formatting and line breaks. Output only the translation.`,
            });
          }
        });
        return undefined;
      }

      if (message.type === 'agent-update') {
        if (tabId === null || message.tabId === tabId) {
          setSnapshot(message.snapshot);
          setAgentError(null);
        }
        return undefined;
      }

      if (message.type === 'agent-save-file') {
        if (tabId === null || message.tabId === tabId) {
          triggerDownload(message.filename, message.content, message.mimeType);
        }
        return undefined;
      }

      if (message.type === 'agent-llm-proxy-abort') {
        if (tabId === null || message.tabId === tabId) {
          abortActiveProxies();
        }
        return undefined;
      }

      if (message.type === 'agent-llm-proxy') {
        if (tabId !== null && message.tabId !== tabId) return undefined;
        const controller = new AbortController();
        proxyControllersRef.current.add(controller);
        void (async () => {
          try {
            let text = '';
            for await (const event of runStream({
              ...message.request,
              signal: controller.signal,
            })) {
              if (event.type === 'text') text += event.text;
              else if (event.type === 'error') {
                sendResponse({ ok: false, error: event.message } satisfies AgentLlmProxyReply);
                return;
              }
            }
            sendResponse({ ok: true, text } satisfies AgentLlmProxyReply);
          } catch (err) {
            const msg = err instanceof Error ? err.message : 'chrome built-in ai request failed.';
            sendResponse({ ok: false, error: msg } satisfies AgentLlmProxyReply);
          } finally {
            proxyControllersRef.current.delete(controller);
          }
        })();
        return true;
      }

      return undefined;
    };

    chrome.runtime.onMessage.addListener(onMessage);
    return () => chrome.runtime.onMessage.removeListener(onMessage);
  }, [abortActiveProxies, active, addCroppedShot, appendEntries, isAnyRunning, lang, settings.replyLanguage, tabId]);

  // Hydrate recent headless autofill (Alt+Shift+F / Alt+Shift+G / right-click) so user can follow up cleanly.
  useEffect(() => {
    if (!active || isSolveRunning) return;
    let cancelled = false;
    void (async () => {
      try {
        const stored = await chrome.storage?.session?.get?.(LAST_AUTOFILL_CONTEXT_KEY);
        const ctx = stored?.[LAST_AUTOFILL_CONTEXT_KEY] as LastAutofillContext | undefined;
        if (!ctx || !ctx.url || !ctx.at || ctx.at <= hydratedContextAt.current) return;
        if (Date.now() - ctx.at > 10 * 60 * 1000) return;
        const liveSnap = await fetchLiveSnapshot('viewport');
        if (cancelled || ctx.at <= hydratedContextAt.current || !liveSnap?.url) return;
        if (!samePageUrl(liveSnap.url, ctx.url)) return;
        hydratedContextAt.current = ctx.at;
        setMode('autofill');
        setActiveAutofillScope(ctx.scope);
        const summaryLine =
          ctx.status ||
          (ctx.summary
            ? t(lang, 'agent.autofillLine', { summary: ctx.summary })
            : t(lang, 'agent.autofillCompleted'));
        setAnswer(summaryLine);
        appendEntries(
          {
            role: 'user',
            text: t(lang, ctx.scope === 'page' ? 'agent.autofillFullPage' : 'agent.autofillVisibleArea'),
          },
          {
            role: 'assistant',
            text: summaryLine,
            ...(ctx.summary ? { autofillSummary: ctx.summary } : {}),
            modelText: ctx.summary
              ? `${summaryLine}\n[Autofill actions (${ctx.mode}): ${ctx.summary}]`
              : summaryLine,
          },
        );
      } catch {
        // ignore if session storage is unavailable
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [active, isSolveRunning, appendEntries]);

  // Auto-scroll timeline as steps & replies arrive.
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [
    entries.length,
    run.text,
    isAgentRunning,
    queuedMessages.length,
    snapshot?.messages.length,
    snapshot?.pendingPrompt?.id,
  ]);

  // Spatial guidance marks helper
  const pushMarksIfChanged = useCallback(
    (rawText: string, allowSpatial: boolean) => {
      if (!allowSpatial) return;
      const marks = extractGuidanceMarks(rawText);
      const sig = JSON.stringify(marks);
      if (sig === lastMarksSig.current) return;
      lastMarksSig.current = sig;
      if (marks.length > 0) {
        chrome.runtime
          .sendMessage({
            type: 'set-guidance',
            marks,
            accent: settings.accent,
          } satisfies RuntimeMessage)
          .catch(() => {});
      }
    },
    [settings.accent],
  );

  // -------------------------------------------------------------------------
  // Integrated Solve / Autofill / Debug / Extract / Refine / Circle actions

  const toggleCircleSelect = useCallback(async () => {
    if (circling) {
      setCircling(false);
      await chrome.runtime
        .sendMessage({ type: 'cancel-circle-select' } satisfies RuntimeMessage)
        .catch(() => {});
      return;
    }
    setCircling(true);
    await chrome.runtime
      .sendMessage({ type: 'start-circle-select', accent: settings.accent } satisfies RuntimeMessage)
      .catch(() => setCircling(false));
  }, [circling, settings.accent]);

  const runSolveTask = useCallback(
    async (trigger: 'solve' | 'autofill' = 'solve', scopeOverride?: AutofillScope) => {
      if (isAnyRunning || shots.busy) return;
      const isAutofill = trigger === 'autofill';
      const scope: AutofillScope =
        scopeOverride ?? (isAutofill ? settings.autofillDefaultScope : 'viewport');
      const isFullPage = isAutofill && scope === 'page';
      const wantSnapshot =
        isAutofill || settings.autofillMode !== 'off' || settings.provider === 'chrome-ai';
      const typedNote = draft.trim();
      const abuseBlock = detectAbusiveUserPrompt(typedNote);
      if (abuseBlock) {
        setAgentError(abuseBlock);
        return;
      }

      let activeShots: Shot[] = shots.shots;
      let activeSnapshot: DomSnapshot | null = wantSnapshot ? latestSnapshot() : null;
      let domOnlyFast = false;

      if (!activeShots.length) {
        if (isAutofill && (settings.autofillFastMode || isFullPage)) {
          const liveSnap = await fetchLiveSnapshot(scope);
          if (liveSnap && liveSnap.fields.length > 0 && (liveSnap.pageText?.length ?? 0) >= 40) {
            activeSnapshot = liveSnap;
            domOnlyFast = true;
          }
        }
        if (!domOnlyFast) {
          if (!settings.autoCapture && !isAutofill) return;
          const captured = await captureShot({
            includeSnapshot: wantSnapshot,
            snapshotScope: scope,
          });
          if (!captured) return;
          activeShots = [captured];
          activeSnapshot = wantSnapshot ? (captured.snapshot ?? null) : null;
        }
      } else if (isAutofill && (!activeSnapshot || (isFullPage && activeSnapshot.scope !== 'page'))) {
        activeSnapshot = await fetchLiveSnapshot(scope);
      }

      setMode(trigger);
      if (isAutofill) setActiveAutofillScope(scope);
      setAgentError(null);
      resetAutofill();
      lastMarksSig.current = '';
      chrome.runtime.sendMessage({ type: 'clear-guidance' } satisfies RuntimeMessage).catch(() => {});

      const includeAutofill = Boolean(activeSnapshot?.fields.length) && wantSnapshot;
      const hasFullViewportShot = activeShots.some((s) => !s.cropped);
      const includeSpatial = !isAutofill && hasFullViewportShot;

      const snappedContext = activeShots
        .map((s) => s.snappedText)
        .filter((txt): txt is string => Boolean(txt?.trim()))
        .join('\n');

      const baseInstruction = isAutofill
        ? isFullPage
          ? AUTOFILL_FULL_PAGE_WITHOUT_NOTE
          : AUTOFILL_WITHOUT_NOTE
        : SOLVE_WITHOUT_NOTE;
      const instructionWithSnap = snappedContext
        ? `${solveWithNote(typedNote, baseInstruction)}\n\nSelected element text:\n${snappedContext}`
        : solveWithNote(typedNote, baseInstruction);
      const instructionWithTabs = withAttachedTabs(instructionWithSnap, attachedTabs);

      const needPageTextForChromeAi = settings.provider === 'chrome-ai';
      const userText = withFieldSnapshot(
        instructionWithTabs,
        includeAutofill || needPageTextForChromeAi ? activeSnapshot : null,
        {
          includePageText: domOnlyFast || isFullPage || needPageTextForChromeAi,
          profile: includeAutofill ? activeProfile : '',
        },
      );

      const tabSuffix = attachedTabs.length
        ? `\n${attachedTabs.map((tab) => `@tab ${tab.title}`).join(' · ')}`
        : '';
      const visibleUserText =
        (typedNote ||
          t(
            lang,
            isAutofill
              ? isFullPage
                ? 'agent.autofillFullPage'
                : 'agent.autofillVisibleArea'
              : 'agent.solvePage',
          )) + tabSuffix;

      const priorHistory: Turn[] = entriesRef.current.map((entry) => ({
        role: entry.role,
        parts: [textPart(entry.modelText ?? entry.text)],
      }));

      appendEntries({ role: 'user', text: visibleUserText, modelText: typedNote || visibleUserText });
      setDraft('');
      setAttachedTabs([]);

      const turns: Turn[] = [
        ...priorHistory,
        {
          role: 'user',
          parts: [
            ...shotParts(activeShots, { useSom: includeAutofill && !isFullPage }),
            textPart(userText),
          ],
        },
      ];

      const system =
        isAutofill && includeAutofill && settings.autofillFastMode
          ? autofillPrompt({
              replyLanguage: settings.replyLanguage,
              codeLanguage: settings.codeLanguage,
              includeAutofill: true,
            })
          : solvePrompt({
              replyLanguage: settings.replyLanguage,
              codeLanguage: settings.codeLanguage,
              includeAutofill,
              includeSpatial,
              includeNextActions: false,
            });

      preloadMarkdown();
      await startRun({
        system,
        turns,
        settings,
        keys,
        ...(isAutofill
          ? { modelOverride: fastModelFor(settings.models, settings.fastModels, settings.provider) }
          : {}),
        ...(isAutofill && settings.autofillFastMode ? { effortOverride: 'low' as const } : {}),
        onRawText(rawText) {
          pushMarksIfChanged(rawText, includeSpatial);
          if (!includeAutofill) return;
          const partial = extractPartialAutofillPlan(rawText, activeSnapshot);
          if (partial) previewPlan(partial, { force: isAutofill });
        },
        onFinish(result) {
          const guidance = extractGuidance(result.rawText);
          const extracted = extractAutofillPlan(result.rawText, activeSnapshot);
          const planContext = formatAutofillPlanContext(extracted.plan);
          const displayText =
            guidance.displayText ||
            extracted.displayText ||
            result.text ||
            (planContext ? t(lang, 'agent.autofillReady', { summary: planContext }) : '');
          const modelText = planContext
            ? `${displayText}\n[Autofill actions proposed: ${planContext}]`
            : displayText;

          const [assistantEntry] = appendEntries({
            role: 'assistant',
            text: displayText,
            modelText,
            ...(result.reasoning ? { reasoning: result.reasoning } : {}),
            ...(planContext ? { autofillSummary: planContext } : {}),
          });
          setAnswer(displayText);
          clearLive();
          clearShots();

          if (includeSpatial && guidance.marks.length > 0) {
            chrome.runtime
              .sendMessage({
                type: 'set-guidance',
                marks: guidance.marks,
                accent: settings.accent,
              } satisfies RuntimeMessage)
              .catch(() => {});
          }
          void presentPlan(extracted.plan, {
            force: isAutofill,
            focusFirst:
              isFullPage && (extracted.plan?.actions.length ?? 0) > 1
                ? false
                : isAutofill && settings.autofillTabToAccept,
          }).then((appliedResult) => {
            if (appliedResult && assistantEntry) {
              patchEntryModelText(
                assistantEntry.id,
                `[Autofill applied: ${summarizeAutofillResult(appliedResult)}]`,
              );
            }
          });
        },
      });
    },
    [
      isAnyRunning,
      shots.busy,
      shots.shots,
      settings,
      keys,
      draft,
      latestSnapshot,
      captureShot,
      resetAutofill,
      attachedTabs,
      activeProfile,
      appendEntries,
      patchEntryModelText,
      shotParts,
      startRun,
      pushMarksIfChanged,
      previewPlan,
      presentPlan,
      clearLive,
      clearShots,
    ],
  );

  const sendSolveFollowUp = useCallback(
    async (
      overrideText?: string,
      options?: {
        overrideShots?: Shot[];
        visibleText?: string;
        promptText?: string;
        skipAutofill?: boolean;
        preserveComposer?: boolean;
      },
    ) => {
      const hasOverrideShots = Boolean(options?.overrideShots?.length);
      if (isAnyRunning || (!hasOverrideShots && !options?.preserveComposer && shots.busy)) return;
      const text = (overrideText ?? draft).trim();
      const abuseBlock = detectAbusiveUserPrompt(text);
      if (abuseBlock) {
        setAgentError(abuseBlock);
        return;
      }
      const activeShots: Shot[] = hasOverrideShots
        ? options!.overrideShots!
        : options?.preserveComposer
          ? []
          : shots.shots;
      const useComposerExtras = !hasOverrideShots && !options?.preserveComposer;
      const activeTabs = useComposerExtras ? attachedTabs : [];
      const activeFiles = useComposerExtras ? uploadedFiles : [];
      if (
        !text &&
        !options?.promptText &&
        !activeShots.length &&
        !activeTabs.length &&
        !activeFiles.length
      ) {
        return;
      }

      const scope: AutofillScope =
        mode === 'autofill' ? activeAutofillScope : settings.autofillDefaultScope;
      const isFullPage = scope === 'page';
      const wantSnapshot =
        !options?.skipAutofill &&
        (mode === 'autofill' || settings.autofillMode !== 'off' || settings.provider === 'chrome-ai');
      let activeSnapshot: DomSnapshot | null = wantSnapshot ? latestSnapshot() : null;
      if (wantSnapshot && !activeSnapshot) {
        activeSnapshot = await fetchLiveSnapshot(scope);
      }

      const includeAutofill =
        Boolean(activeSnapshot?.fields.length) && wantSnapshot && !options?.skipAutofill;
      const includeSpatial = !options?.skipAutofill && activeShots.some((s) => !s.cropped);
      const snappedContext = activeShots
        .map((s) => s.snappedText)
        .filter((txt): txt is string => Boolean(txt?.trim()))
        .join('\n');

      const tabSuffix = [
        ...activeTabs.map((tab) => `@tab ${tab.title}`),
        ...activeFiles.map((file) => file.name),
      ].join(' · ');
      const contextSuffix = tabSuffix ? `\n${tabSuffix}` : '';
      const visibleUserText =
        (options?.visibleText ??
          (text ||
            (activeFiles.length
              ? activeFiles.map((file) => file.name).join(', ')
              : activeTabs.length
                ? t(lang, 'agent.useAttachedTab')
                : t(lang, 'agent.lookAtScreenshot')))) + contextSuffix;

      const promptBase =
        options?.promptText ??
        (text ||
          (activeFiles.length
            ? 'Inspect the attached file(s) and respond.'
            : activeTabs.length
              ? 'Use the attached reference tab context.'
              : 'Inspect this screenshot and respond.'));
      const promptWithSnap = snappedContext
        ? `${promptBase}\n\nSelected element text:\n${snappedContext}`
        : promptBase;
      const filesBlock = activeFiles
        .map((file) => `Attached file (${file.name}):\n${file.content}`)
        .join('\n\n');
      const promptWithFiles = filesBlock ? `${promptWithSnap}\n\n${filesBlock}` : promptWithSnap;
      const promptWithTabs = withAttachedTabs(promptWithFiles, activeTabs);
      const needPageTextForChromeAi = settings.provider === 'chrome-ai' && !options?.skipAutofill;
      const promptText = withFieldSnapshot(
        promptWithTabs,
        includeAutofill || needPageTextForChromeAi ? activeSnapshot : null,
        {
          includePageText: Boolean(activeSnapshot?.fields.length) || needPageTextForChromeAi,
          profile: includeAutofill ? activeProfile : '',
        },
      );

      const history: Turn[] = [
        ...entriesRef.current.map((entry) => ({
          role: entry.role,
          parts: [textPart(entry.modelText ?? entry.text)],
        })),
        {
          role: 'user' as const,
          parts: [
            ...shotParts(activeShots, { useSom: includeAutofill && !isFullPage }),
            textPart(promptText),
          ],
        },
      ];

      appendEntries({ role: 'user', text: visibleUserText, modelText: visibleUserText });
      if (useComposerExtras) {
        setDraft('');
        setAttachedTabs([]);
        setUploadedFiles([]);
        clearShots();
      } else if (options?.overrideShots) {
        for (const shotItem of options.overrideShots) removeShot(shotItem.id);
      }
      setAgentError(null);
      lastMarksSig.current = '';

      preloadMarkdown();
      await startRun({
        system: chatPrompt({
          replyLanguage: settings.replyLanguage,
          codeLanguage: settings.codeLanguage,
          includeAutofill,
          includeSpatial,
          includeNextActions: false,
        }),
        turns: history,
        settings,
        keys,
        onRawText(rawText) {
          pushMarksIfChanged(rawText, includeSpatial);
          if (!includeAutofill) return;
          const partial = extractPartialAutofillPlan(rawText, activeSnapshot);
          if (partial) previewPlan(partial, { force: mode === 'autofill' });
        },
        onFinish(result) {
          const guidance = extractGuidance(result.rawText);
          const extracted = extractAutofillPlan(result.rawText, activeSnapshot);
          const planContext = formatAutofillPlanContext(extracted.plan);
          const displayText =
            guidance.displayText ||
            extracted.displayText ||
            result.text ||
            (planContext ? t(lang, 'agent.autofillUpdated', { summary: planContext }) : '');
          const modelText = planContext
            ? `${displayText}\n[Autofill actions proposed: ${planContext}]`
            : displayText;

          const [assistantEntry] = appendEntries({
            role: 'assistant',
            text: displayText,
            modelText,
            ...(result.reasoning ? { reasoning: result.reasoning } : {}),
            ...(planContext ? { autofillSummary: planContext } : {}),
          });
          setAnswer(displayText);
          clearLive();

          if (includeSpatial && guidance.marks.length > 0) {
            chrome.runtime
              .sendMessage({
                type: 'set-guidance',
                marks: guidance.marks,
                accent: settings.accent,
              } satisfies RuntimeMessage)
              .catch(() => {});
          }
          if (extracted.plan && extracted.plan.actions.length > 0) {
            void presentPlan(extracted.plan, {
              force: mode === 'autofill' || settings.autofillMode !== 'off',
              focusFirst:
                isFullPage && extracted.plan.actions.length > 1
                  ? false
                  : settings.autofillTabToAccept,
            }).then((appliedResult) => {
              if (appliedResult && assistantEntry) {
                patchEntryModelText(
                  assistantEntry.id,
                  `[Autofill applied: ${summarizeAutofillResult(appliedResult)}]`,
                );
              }
            });
          }
        },
      });
    },
    [
      isAnyRunning,
      shots.busy,
      shots.shots,
      draft,
      attachedTabs,
      uploadedFiles,
      mode,
      activeAutofillScope,
      settings,
      keys,
      latestSnapshot,
      activeProfile,
      shotParts,
      appendEntries,
      patchEntryModelText,
      clearShots,
      removeShot,
      startRun,
      pushMarksIfChanged,
      previewPlan,
      presentPlan,
      clearLive,
      lang,
    ],
  );
  sendSolveFollowUpRef.current = sendSolveFollowUp;

  const handleAutofillAction = useCallback(
    (scope: AutofillScope) => {
      if (scope === activeAutofillScope && autofill.plan && !autofill.busy) {
        void applyAutofill();
        return;
      }
      void runSolveTask('autofill', scope);
    },
    [activeAutofillScope, autofill.plan, autofill.busy, applyAutofill, runSolveTask],
  );

  const handleSummarizePage = useCallback(async () => {
    setToolsOpen(false);
    if (isAnyRunning || summarizing) return;
    setAgentError(null);
    setSummarizing(true);
    try {
      const snap = await fetchLiveSnapshot('page');
      const pageText = snap?.pageText?.trim() ?? '';
      if (!pageText) {
        setAgentError(t(lang, 'agent.summarizeEmpty'));
        return;
      }
      const onDevice = await tryChromeSummarizer(pageText, {
        type: 'key-points',
        format: 'markdown',
        length: 'medium',
        context: snap?.title ? `Page: ${snap.title}` : undefined,
      });
      if (onDevice) {
        const userLabel = t(lang, 'agent.summarizeAction');
        appendEntries(
          { role: 'user', text: userLabel, modelText: userLabel },
          { role: 'assistant', text: onDevice, modelText: onDevice },
        );
        setAnswer(onDevice);
        return;
      }
      const targetLanguage =
        settings.replyLanguage !== 'auto'
          ? settings.replyLanguage
          : (UI_LANGUAGES.find((entry) => entry.id === lang)?.label ?? lang);
      await sendSolveFollowUpRef.current(undefined, {
        skipAutofill: true,
        preserveComposer: true,
        visibleText: t(lang, 'agent.summarizeAction'),
        promptText: `Summarize this page into concise key points in ${targetLanguage}. Stick strictly to facts present in the text.\n\nTitle: ${snap?.title ?? ''}\nURL: ${snap?.url ?? ''}\n\n${pageText.slice(0, 14_000)}`,
      });
    } finally {
      setSummarizing(false);
    }
  }, [appendEntries, isAnyRunning, lang, settings.replyLanguage, summarizing]);

  const handleRewriteDraft = useCallback(async () => {
    setToolsOpen(false);
    const raw = draft.trim();
    if (!raw || isAnyRunning || rewriting) return;
    setAgentError(null);
    setRewriting(true);
    const controller = new AbortController();
    proxyControllersRef.current.add(controller);
    try {
      const onDevice = await tryChromeRewriter(
        raw,
        'Improve clarity, grammar, and conciseness while keeping the same meaning and language.',
        controller.signal,
      );
      if (onDevice && !controller.signal.aborted) {
        setDraft(onDevice);
        return;
      }
      let out = '';
      let errMsg = '';
      for await (const event of runStream({
        provider: settings.provider,
        model: fastModelFor(settings.models, settings.fastModels, settings.provider),
        apiKey: keys[settings.provider],
        baseUrl: settings.provider === 'custom' ? settings.customBaseUrl : undefined,
        system:
          'Rewrite the user text for clarity, grammar, and conciseness. Keep the same language and meaning. Return only the rewritten text with no quotes or extra commentary.',
        turns: [{ role: 'user', parts: [textPart(raw)] }],
        effort: 'low',
        maxTokens: 1024,
        signal: controller.signal,
      })) {
        if (event.type === 'text') out += event.text;
        else if (event.type === 'error') errMsg = event.message;
      }
      const cleaned = out.trim();
      if (controller.signal.aborted) return;
      if (cleaned) setDraft(cleaned);
      else setAgentError(errMsg || t(lang, 'agent.rewriteFailed'));
    } catch {
      if (!controller.signal.aborted) setAgentError(t(lang, 'agent.rewriteFailed'));
    } finally {
      proxyControllersRef.current.delete(controller);
      if (!controller.signal.aborted) setRewriting(false);
    }
  }, [draft, isAnyRunning, keys, lang, rewriting, settings]);

  // -------------------------------------------------------------------------
  // Autonomous Browser Agent actions

  const handleCompact = useCallback(async () => {
    await chrome.runtime
      .sendMessage({ type: 'agent-compact' } satisfies RuntimeMessage)
      .catch(() => {});
  }, []);

  const submitAgentPrompt = useCallback(
    async (
      overridePrompt?: string,
      context?: string,
      activeDelivery: 'queue' | 'now' = 'queue',
    ) => {
      const prompt = (overridePrompt ?? draft).trim();
      if (!prompt || busyStart) return;
      if (/^\/compact$/i.test(prompt)) {
        setDraft('');
        await handleCompact();
        return;
      }

      setAgentError(null);
      setDraft('');

      if (isAgentActive) {
        const reply = (await chrome.runtime
          .sendMessage(
            activeDelivery === 'now'
              ? ({ type: 'agent-steer', text: prompt } satisfies RuntimeMessage)
              : ({ type: 'agent-queue', text: prompt } satisfies RuntimeMessage),
          )
          .catch(() => null)) as AckReply | null;
        if (!reply?.ok) {
          setDraft(prompt);
          setAgentError(reply?.error ?? t(lang, 'agent.steerFailed'));
        }
        return;
      }

      setBusyStart(true);
      try {
        const reply = (await chrome.runtime
          .sendMessage({
            type: 'agent-start',
            prompt,
            mode: agentMode,
            ...(context?.trim() ? { context: context.trim().slice(0, 1_400) } : {}),
          } satisfies RuntimeMessage)
          .catch(() => null)) as AgentStateReply | null;
        if (!reply?.ok) {
          setAgentError(reply?.error ?? t(lang, 'agent.startFailed'));
          setDraft(prompt);
        } else if (reply.snapshot) {
          setSnapshot(reply.snapshot);
        }
      } finally {
        setBusyStart(false);
      }
    },
    [busyStart, draft, handleCompact, isAgentActive, lang, agentMode],
  );

  // Unified composer submit: steers active agent, sends attached shots/tabs to Solve, or starts Agent!
  const handleComposerSubmit = useCallback(() => {
    if (isAgentActive) {
      void submitAgentPrompt();
      return;
    }
    if (shots.shots.length > 0 || attachedTabs.length > 0 || uploadedFiles.length > 0) {
      void sendSolveFollowUp();
      return;
    }
    const trimmed = draft.trim();
    if (!trimmed) return;
    const latestSolveContext =
      [...entriesRef.current].reverse().find((e) => e.role === 'assistant')?.text ?? answer;
    const webSearchDirective = webSearch
      ? 'Web search mode is ON: search the live web in the browser (e.g. Google or DuckDuckGo) to verify current facts, read the top relevant source(s), and cite URLs in your answer.'
      : '';
    const combinedContext = [webSearchDirective, latestSolveContext]
      .filter((part) => Boolean(part?.trim()))
      .join('\n\n');
    void submitAgentPrompt(trimmed, combinedContext || undefined);
  }, [
    isAgentActive,
    shots.shots.length,
    attachedTabs.length,
    uploadedFiles.length,
    draft,
    answer,
    webSearch,
    submitAgentPrompt,
    sendSolveFollowUp,
  ]);

  // Launch or seed tasks passed into AgentTab (e.g. context-menu quote or shortcut).
  useEffect(() => {
    if (!seed || seed.nonce === 0 || seed.nonce === lastSeedNonceRef.current) return;
    if (!seed.prompt.trim()) return;
    lastSeedNonceRef.current = seed.nonce;
    if (seed.autoSubmit === false) {
      setDraft(seed.prompt);
      inputRef.current?.focus();
      return;
    }
    void submitAgentPrompt(seed.prompt, seed.context);
  }, [seed, submitAgentPrompt]);

  const handleStopAll = useCallback(async () => {
    abortActiveProxies();
    if (isSolveRunning) stopRun();
    if (isAgentActive) {
      await chrome.runtime
        .sendMessage({ type: 'agent-stop' } satisfies RuntimeMessage)
        .catch(() => {});
    }
  }, [abortActiveProxies, isAgentActive, isSolveRunning, stopRun]);

  const isModelThinking = Boolean(
    active &&
      (busyStart ||
        (isSolveRunning && !run.text) ||
        (isAgentRunning && !snapshot?.pendingPrompt)),
  );

  useEffect(() => {
    onThinkingChange?.(isModelThinking);
  }, [isModelThinking, onThinkingChange]);

  useEffect(() => () => onThinkingChange?.(false), [onThinkingChange]);

  const handleClearAll = useCallback(async () => {
    abortActiveProxies();
    resetRun();
    clearShots();
    resetAutofill();
    entriesRef.current = [];
    initialSolveIdsRef.current = new Set();
    initialAgentIdsRef.current = new Set();
    hydratedContextAt.current = 0;
    setEntries([]);
    setAttachedTabs([]);
    setUploadedFiles([]);
    setAnswer('');
    setDraft('');
    setAgentError(null);
    setCopiedId(null);
    setMode('solve');
    lastMarksSig.current = '';
    void patchTabSession(tabId, { solve: emptySolveSession() });
    chrome.runtime.sendMessage({ type: 'clear-guidance' } satisfies RuntimeMessage).catch(() => {});
    chrome.storage?.session?.remove?.(LAST_AUTOFILL_CONTEXT_KEY)?.catch?.(() => {});
    await chrome.runtime
      .sendMessage({ type: 'agent-clear' } satisfies RuntimeMessage)
      .catch(() => {});
    setSnapshot(null);
  }, [abortActiveProxies, tabId, resetRun, clearShots, resetAutofill]);

  const handleAnswerPrompt = useCallback(async (promptAnswer: AgentPromptAnswer) => {
    await chrome.runtime
      .sendMessage({ type: 'agent-answer', answer: promptAnswer } satisfies RuntimeMessage)
      .catch(() => {});
  }, []);

  const handlePromoteQueued = useCallback(async (id: string) => {
    await chrome.runtime
      .sendMessage({ type: 'agent-queue-send-now', id } satisfies RuntimeMessage)
      .catch(() => {});
  }, []);

  const handleRemoveQueued = useCallback(async (id: string) => {
    await chrome.runtime
      .sendMessage({ type: 'agent-queue-remove', id } satisfies RuntimeMessage)
      .catch(() => {});
  }, []);

  // Cmd/Ctrl+Enter applies active autofill suggestions quickly.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        if (autofill.plan && !autofill.busy && !isAnyRunning) {
          event.preventDefault();
          void applyAutofill();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [autofill.plan, autofill.busy, isAnyRunning, applyAutofill]);

  // Register keyboard / manifest command handle (`capture`, `circle`, `autofill`, `autofill-page`).
  useEffect(() => {
    if (!register) return;
    register({
      run(command) {
        if (command === 'capture') {
          void captureShot({ includeSnapshot: settings.autofillMode !== 'off' });
        } else if (command === 'circle') {
          void toggleCircleSelect();
        } else if (command === 'autofill') {
          handleAutofillAction('viewport');
        } else if (command === 'autofill-page') {
          handleAutofillAction('page');
        }
      },
    });
    return () => register(null);
  }, [
    register,
    captureShot,
    settings.autofillMode,
    toggleCircleSelect,
    handleAutofillAction,
  ]);

  const onComposerKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        if (isAgentActive) {
          void submitAgentPrompt(undefined, undefined, event.altKey ? 'now' : 'queue');
        } else {
          handleComposerSubmit();
        }
      }
    },
    [handleComposerSubmit, isAgentActive, submitAgentPrompt],
  );

  const copySolveEntry = useCallback((id: number, text: string) => {
    const raw = text.trim();
    if (!raw) return;
    void navigator.clipboard.writeText(raw).then(
      () => {
        setCopiedId(id);
        window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1500);
      },
      () => {},
    );
  }, []);

  const lastSolveAssistantId = (() => {
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      if (entries[i]!.role === 'assistant') return entries[i]!.id;
    }
    return null;
  })();

  const effectiveAgentMaxTurns = snapshot?.maxTurns ?? settings.agentMaxTurns;

  return (
    <div
      data-agent-tab
      onDragOver={handlePanelDragOver}
      onDragLeave={handlePanelDragLeave}
      onDrop={handlePanelDrop}
      className={`flex min-h-0 min-w-0 flex-1 flex-col bg-surface ${
        draggingFiles ? 'ring-2 ring-inset ring-accent' : ''
      }`}
    >
      {/* Main unified conversation + solve answers + live browser action timeline */}
      <div
        ref={bodyRef}
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto overflow-x-hidden px-3 py-3"
      >
        {!hasAnyContent ? (
          <div className="flex h-full min-h-[168px] flex-col items-center justify-center gap-4 px-2 pb-10 pt-4 text-center">
            <div
              className="flex h-14 w-14 items-center justify-center rounded-lg border border-border bg-white p-1.5"
              aria-hidden="true"
            >
              <img src="icons/logo-mark.png" alt="" className="h-full w-full object-contain" />
            </div>
            <div className="flex flex-col items-center gap-1">
              <p className="tw-display m-0 text-lg font-semibold text-foreground">
                {t(lang, 'agent.emptyTitle')}
              </p>
              <p className="m-0 max-w-[300px] text-xs leading-snug text-muted">
                {t(lang, 'agent.emptyBody')}
              </p>
            </div>
            <div className="flex w-full max-w-[320px] flex-col gap-0.5">
              {[
                {
                  id: 'solve',
                  label: t(lang, 'agent.suggestSolve'),
                  shortcut: formatShortcutDisplay(settings.shortcuts.capture),
                  icon: <IconCamera size={14} />,
                  onClick: () => void runSolveTask('solve'),
                },
                {
                  id: 'autofill',
                  label: t(lang, 'agent.suggestAutofill'),
                  shortcut: formatShortcutDisplay(
                    settings.autofillDefaultScope === 'page'
                      ? settings.shortcuts.autofillPage
                      : settings.shortcuts.autofill,
                  ),
                  icon: <IconWand size={14} />,
                  onClick: () => handleAutofillAction(settings.autofillDefaultScope),
                },
                {
                  id: 'select',
                  label: t(lang, 'agent.suggestSelect'),
                  shortcut: formatShortcutDisplay(settings.shortcuts.circleSelect),
                  icon: <IconCrop size={14} />,
                  onClick: () => void toggleCircleSelect(),
                },
              ].map((item) => (
                <button
                  key={item.id}
                  type="button"
                  data-empty-suggestion={item.id}
                  disabled={isAnyRunning || shots.busy || autofill.busy}
                  onClick={item.onClick}
                  className="flex w-full cursor-pointer items-center gap-2.5 rounded-md border-0 bg-transparent px-2.5 py-2 text-left text-xs text-foreground transition-colors duration-[120ms] hover:bg-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:pointer-events-none disabled:opacity-45"
                >
                  <span className="inline-flex shrink-0 text-muted">{item.icon}</span>
                  <span className="min-w-0 flex-1 truncate font-medium">{item.label}</span>
                  {item.shortcut !== 'not set' ? <Kbd>{item.shortcut}</Kbd> : null}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <>
            {hasClearable && !isAnyRunning ? (
              <div className="flex shrink-0 items-center justify-end">
                <Button
                  tone="quiet"
                  size="sm"
                  data-agent-clear
                  aria-label={t(lang, 'agent.clear')}
                  title={t(lang, 'agent.clear')}
                  className="w-7 !px-0"
                  onClick={() => void handleClearAll()}
                >
                  <IconTrash size={14} />
                </Button>
              </div>
            ) : null}

            {/* Solve / Autofill entries */}
            {entries.map((entry) => {
              const enterClass = !initialSolveIdsRef.current.has(entry.id) ? ' tw-msg-enter' : '';
              if (entry.role === 'user') {
                return (
                  <div
                    key={`se-${entry.id}`}
                    className={`self-end max-w-[85%] rounded-md bg-elevated px-3 py-2 text-sm leading-[1.55] text-foreground${enterClass}`}
                  >
                    {entry.text}
                  </div>
                );
              }
              const isLastSolve = !hasAgentHistory && !isSolveRunning && entry.id === lastSolveAssistantId;
              const isCopied = copiedId === entry.id;
              return (
                <div
                  key={`se-${entry.id}`}
                  className={`group flex flex-col gap-1.5${enterClass}`}
                >
                  {entry.reasoning ? (
                    <ThinkingDisclosure reasoning={entry.reasoning} uiLanguage={lang} />
                  ) : null}
                  {entry.text ? <Markdown uiLanguage={lang}>{entry.text}</Markdown> : null}
                  {entry.autofillSummary && !entry.text.includes(entry.autofillSummary) ? (
                    <p className="m-0 truncate font-mono text-2xs text-subtle">
                      {t(lang, 'agent.autofillLine', { summary: entry.autofillSummary })}
                    </p>
                  ) : null}
                  {entry.text ? (
                    <div className="flex items-center justify-start">
                      <button
                        type="button"
                        data-action={isLastSolve ? 'copy-answer' : undefined}
                        aria-label={t(lang, isCopied ? 'md.copiedAria' : 'solve.copy')}
                        title={t(lang, isCopied ? 'solve.copied' : 'solve.copy')}
                        onClick={() => copySolveEntry(entry.id, entry.text)}
                        className={`inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent text-muted transition-[color,background-color,opacity] duration-[120ms] hover:bg-elevated hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
                          isLastSolve || isCopied
                            ? 'opacity-100'
                            : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                        } ${isCopied ? 'text-success-foreground' : ''}`}
                      >
                        {isCopied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })}

            {isSolveRunning || liveSolveText ? (
              <div className="flex flex-col gap-1.5">
                {run.reasoning ? (
                  <ThinkingDisclosure
                    reasoning={run.reasoning}
                    streaming={isSolveRunning && !run.text}
                    uiLanguage={lang}
                  />
                ) : null}
                {run.text ? (
                  <Markdown uiLanguage={lang} streaming={isSolveRunning}>
                    {run.text}
                  </Markdown>
                ) : null}
                {isSolveRunning && !run.text ? (
                  <AnswerSkeleton
                    label={
                      mode === 'debug'
                        ? t(lang, 'solve.skeletonDebug')
                        : mode === 'autofill'
                          ? activeAutofillScope === 'page'
                            ? t(lang, 'solve.skeletonAutofillPage')
                            : t(lang, 'solve.skeletonAutofillView')
                          : t(lang, 'solve.skeletonSolve')
                    }
                  />
                ) : null}
              </div>
            ) : null}

            {/* Autonomous Browser Agent messages */}
            {snapshot?.messages.length ? (
              <AgentMessageList
                messages={snapshot.messages}
                uiLanguage={lang}
                skipEnterIds={initialAgentIdsRef.current ?? undefined}
                alwaysShowLastCopy={!isSolveRunning && !isAgentRunning}
              />
            ) : null}

            {snapshot?.pendingPrompt ? (
              <PendingPromptCard
                prompt={snapshot.pendingPrompt}
                lang={lang}
                onAnswer={(ans) => void handleAnswerPrompt(ans)}
              />
            ) : null}

            <AgentQueuedList
              items={queuedMessages}
              lang={lang}
              onSendNow={(id) => void handlePromoteQueued(id)}
              onRemove={(id) => void handleRemoveQueued(id)}
            />

            {isAnyRunning || isAwaitingUser ? (
              <div
                role="status"
                aria-live="polite"
                data-agent-status={isAgentRunning ? 'running' : isAwaitingUser ? 'awaiting_user' : 'running'}
                className="flex items-center gap-2 pt-1 font-mono text-2xs tabular-nums text-muted"
              >
                {isAnyRunning ? <Spinner /> : null}
                <span data-agent-running={isAgentRunning ? 'true' : undefined}>
                  {isAgentRunning
                    ? t(lang, 'agent.turnProgress', {
                        turn: Math.max(1, snapshot?.turn ?? 1),
                        max: effectiveAgentMaxTurns > 0 ? effectiveAgentMaxTurns : '∞',
                      })
                    : isAwaitingUser
                      ? t(lang, 'agent.awaitingUser')
                      : t(lang, 'agent.running')}
                </span>
                {isAnyRunning ? (
                  <Button
                    tone="quiet"
                    size="sm"
                    data-agent-stop
                    className="ml-auto text-destructive-foreground hover:bg-destructive-soft"
                    onClick={() => void handleStopAll()}
                  >
                    {t(lang, 'agent.stop')}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </div>

      {/* Notices, AutofillBar, Attached Tabs, and Queued Screenshots */}
      {agentError || voice.error || shots.error || run.error ? (
        <div className="flex shrink-0 flex-col gap-1.5 px-3 pb-1.5">
          {agentError ? <Note tone="bad">{agentError}</Note> : null}
          {voice.error ? (
            <Note tone="bad">
              {voice.error}{' '}
              {voice.needsMicPermission ? (
                <button
                  type="button"
                  onClick={voice.requestMicAccess}
                  className="cursor-pointer border-0 bg-transparent p-0 font-medium text-accent underline underline-offset-2"
                >
                  {t(lang, 'solve.allowMic')}
                </button>
              ) : null}
            </Note>
          ) : null}
          {shots.error ? <Note tone="bad">{shots.error}</Note> : null}
          {run.error ? <Note tone="bad">{run.error}</Note> : null}
        </div>
      ) : null}

      {autofill.plan || autofill.canUndo ? (
        <div className="shrink-0 px-3 pb-1.5">
          <AutofillBar
            autofill={autofill}
            tabToAccept={settings.autofillTabToAccept}
            overlayOpacity={settings.autofillOverlayOpacity}
            acceptShortcut={settings.shortcuts.acceptSuggestion}
            uiLanguage={lang}
          />
        </div>
      ) : null}

      {attachedTabs.length > 0 ? (
        <div className="shrink-0 px-3 pb-1.5">
          <AttachedTabStrip
            tabs={attachedTabs}
            uiLanguage={lang}
            onRemove={(id) => setAttachedTabs((curr) => curr.filter((tab) => tab.tabId !== id))}
          />
        </div>
      ) : null}

      {uploadedFiles.length > 0 ? (
        <div data-uploaded-files className="flex shrink-0 flex-wrap gap-1 px-3 pb-1.5">
          {uploadedFiles.map((file) => (
            <span
              key={file.id}
              className="inline-flex max-w-full items-center gap-1 rounded-sm border border-border-strong bg-elevated px-1.5 py-0.5 font-mono text-2xs text-foreground"
            >
              <span className="truncate max-w-[180px]">{file.name}</span>
              <button
                type="button"
                aria-label={t(lang, 'solve.removeFileAria', { name: file.name })}
                onClick={() =>
                  setUploadedFiles((curr) => curr.filter((item) => item.id !== file.id))
                }
                className="inline-flex cursor-pointer items-center border-0 bg-transparent px-0.5 text-subtle hover:text-foreground"
              >
                <IconClose size={14} className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      ) : null}

      {shots.shots.length > 0 ? (
        <div className="shrink-0 px-3 pb-1.5">
          <ShotStrip
            shots={shots.shots}
            onRemove={shots.remove}
            uiLanguage={lang}
            label={t(lang, hasSolveThread ? 'solve.shotsFollowUp' : 'solve.shotsDefault')}
          />
        </div>
      ) : null}

      {/* Unified bottom composer box */}
      <div className="relative shrink-0 bg-surface px-3 pb-3 pt-2">
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/*,.txt,.md,.markdown,.csv,.tsv,.json,.xml,.html,.htm,.css,.js,.jsx,.ts,.tsx,.py,.java,.c,.cpp,.h,.hpp,.go,.rs,.sql,.yaml,.yml,.log,.sh"
          className="hidden"
          onChange={handleUploadFiles}
        />

        <div className="relative rounded-md border border-border bg-surface p-2.5 transition-[border-color,box-shadow] duration-150 focus-within:border-border-strong focus-within:ring-2 focus-within:ring-accent/30">
          <textarea
            ref={inputRef}
            data-agent-input
            rows={2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onComposerKeyDown}
            onPaste={handleComposerPaste}
            placeholder={
              voice.listening
                ? t(lang, 'solve.placeholderListening')
                : isAgentActive || busyStart || hasAnyContent
                  ? t(lang, 'agent.placeholderSteer')
                  : t(lang, 'agent.placeholder')
            }
            className="max-h-28 min-h-[40px] w-full resize-none border-0 bg-transparent p-0 text-sm leading-[1.55] text-foreground outline-none placeholder:text-subtle"
          />

          <div className="mt-2 flex items-center gap-1">
            <button
              type="button"
              data-action="agent-capture"
              aria-label={t(lang, 'solve.screenshot')}
              disabled={isAnyRunning || shots.busy}
              onClick={() =>
                void captureShot({ includeSnapshot: settings.autofillMode !== 'off' })
              }
              title={t(lang, 'solve.screenshotTitle', {
                key: formatShortcutDisplay(settings.shortcuts.capture),
              })}
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent text-muted transition-[color,background-color,transform] duration-100 ease-out hover:bg-elevated hover:text-foreground active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:pointer-events-none disabled:opacity-45"
            >
              {shots.busy ? <Spinner /> : <IconCamera size={14} />}
            </button>

            <button
              type="button"
              data-action="agent-circle"
              aria-label={t(lang, circling ? 'solve.cancelCircle' : 'solve.circle')}
              aria-pressed={circling}
              disabled={isAnyRunning || shots.busy}
              onClick={() => void toggleCircleSelect()}
              title={t(lang, 'solve.circleTitle', {
                key: formatShortcutDisplay(settings.shortcuts.circleSelect),
              })}
              className={`inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-sm border-0 transition-[color,background-color,transform] duration-100 ease-out active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:pointer-events-none disabled:opacity-45 ${
                circling
                  ? 'bg-elevated text-accent'
                  : 'bg-transparent text-muted hover:bg-elevated hover:text-foreground'
              }`}
            >
              {circling ? <IconClose size={14} /> : <IconCrop size={14} />}
            </button>

            <button
              type="button"
              data-action="agent-autofill"
              aria-label={t(lang, 'solve.autofill')}
              disabled={isAnyRunning || shots.busy || autofill.busy}
              onClick={() => {
                setToolsOpen(false);
                handleAutofillAction(settings.autofillDefaultScope);
              }}
              title={t(
                lang,
                settings.autofillDefaultScope === 'page'
                  ? 'solve.scopePageTitle'
                  : 'solve.scopeViewTitle',
                {
                  key: formatShortcutDisplay(
                    settings.autofillDefaultScope === 'page'
                      ? settings.shortcuts.autofillPage
                      : settings.shortcuts.autofill,
                  ),
                },
              )}
              className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-sm border-0 bg-transparent text-muted transition-[color,background-color,transform] duration-100 ease-out hover:bg-elevated hover:text-foreground active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:pointer-events-none disabled:opacity-45"
            >
              {autofill.busy || (isSolveRunning && mode === 'autofill') ? (
                <Spinner />
              ) : (
                <IconWand size={14} />
              )}
            </button>

            <div ref={toolsAnchorRef}>
              <Button
                tone={toolsOpen ? 'plain' : 'quiet'}
                size="sm"
                data-action="agent-tools"
                aria-expanded={toolsOpen}
                aria-haspopup="menu"
                aria-label={t(lang, 'solve.tools')}
                onClick={() => setToolsOpen((open) => !open)}
                title={t(lang, 'solve.tools')}
                className="min-w-7 px-1.5"
              >
                {toolsOpen ? <IconClose size={14} /> : <IconPlus size={14} />}
                {toolBadgeCount > 0 ? (
                  <span className="rounded-sm border border-border bg-elevated px-1 font-mono text-2xs tabular-nums leading-tight text-foreground">
                    {toolBadgeCount}
                  </span>
                ) : null}
              </Button>

              <div
                ref={(node) => {
                  if (node) node.inert = !toolsOpen;
                }}
                role="menu"
                data-agent-tools-tray
                data-open={toolsOpen ? 'true' : 'false'}
                aria-hidden={!toolsOpen}
                aria-label={t(lang, 'solve.tools')}
                className="tw-popover absolute bottom-full left-0 z-30 mb-1.5 flex w-60 max-w-full flex-col gap-0.5 rounded-lg border border-border-strong bg-elevated p-1.5"
              >
                <button
                  type="button"
                  role="menuitem"
                  data-action="agent-upload"
                  aria-label={t(lang, 'solve.upload')}
                  title={t(lang, 'solve.uploadTitle')}
                  disabled={isAnyRunning || shots.busy}
                  onClick={() => {
                    fileInputRef.current?.click();
                    setToolsOpen(false);
                  }}
                  className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-sm border-0 bg-transparent px-2 text-left text-xs text-foreground transition-colors duration-[120ms] hover:bg-elevated-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:pointer-events-none disabled:opacity-45"
                >
                  <span className="inline-flex shrink-0 text-muted">
                    <IconUpload size={14} />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{t(lang, 'solve.upload')}</span>
                </button>

                <TabPickerMenuItem
                  attached={attachedTabs}
                  onAttach={(tab) => setAttachedTabs((curr) => [...curr, tab])}
                  onClosePopover={() => setToolsOpen(false)}
                  disabled={isAnyRunning}
                  uiLanguage={lang}
                />

                <button
                  type="button"
                  role="menuitem"
                  data-action="agent-summarize"
                  aria-label={t(lang, 'solve.summarize')}
                  title={t(lang, 'solve.summarizeTitle')}
                  disabled={isAnyRunning || summarizing}
                  onClick={() => void handleSummarizePage()}
                  className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-sm border-0 bg-transparent px-2 text-left text-xs text-foreground transition-colors duration-[120ms] hover:bg-elevated-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:pointer-events-none disabled:opacity-45"
                >
                  <span className="inline-flex shrink-0 text-muted">
                    {summarizing ? <Spinner /> : <IconList size={14} />}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{t(lang, 'solve.summarize')}</span>
                </button>

                <button
                  type="button"
                  role="menuitem"
                  data-action="agent-rewrite"
                  aria-label={t(lang, 'solve.rewriteDraft')}
                  title={t(lang, 'solve.rewriteDraftTitle')}
                  disabled={isAnyRunning || rewriting || !draft.trim()}
                  onClick={() => void handleRewriteDraft()}
                  className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-sm border-0 bg-transparent px-2 text-left text-xs text-foreground transition-colors duration-[120ms] hover:bg-elevated-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:pointer-events-none disabled:opacity-45"
                >
                  <span className="inline-flex shrink-0 text-muted">
                    {rewriting ? <Spinner /> : <IconEdit size={14} />}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{t(lang, 'solve.rewriteDraft')}</span>
                </button>

                <button
                  type="button"
                  role="menuitemcheckbox"
                  aria-checked={webSearch}
                  data-action="agent-web-search"
                  aria-label={t(lang, 'solve.webSearch')}
                  title={t(lang, 'solve.webSearchTitle')}
                  disabled={isAnyRunning}
                  onClick={() => setWebSearch((on) => !on)}
                  className={`flex h-7 w-full cursor-pointer items-center gap-2 rounded-sm border-0 px-2 text-left text-xs transition-colors duration-[120ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:pointer-events-none disabled:opacity-45 ${
                    webSearch
                      ? 'bg-elevated-hover font-medium text-foreground'
                      : 'bg-transparent text-foreground hover:bg-elevated-hover'
                  }`}
                >
                  <span className="inline-flex shrink-0 text-muted">
                    <IconGlobe size={14} />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{t(lang, 'solve.webSearch')}</span>
                  {webSearch ? <IconCheck size={14} className="shrink-0 text-accent" /> : null}
                </button>

                {canAdjustEffort ? (
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={deepThinking}
                    data-action="agent-deep-thinking"
                    aria-label={t(lang, 'solve.deepThinking')}
                    title={t(lang, 'solve.deepThinkingTitle')}
                    disabled={isAnyRunning}
                    onClick={() =>
                      void update({ effort: deepThinking ? 'low' : lastHighEffortRef.current })
                    }
                    className={`flex h-7 w-full cursor-pointer items-center gap-2 rounded-sm border-0 px-2 text-left text-xs transition-colors duration-[120ms] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:pointer-events-none disabled:opacity-45 ${
                      deepThinking
                        ? 'bg-elevated-hover font-medium text-foreground'
                        : 'bg-transparent text-foreground hover:bg-elevated-hover'
                    }`}
                  >
                    <span className="inline-flex shrink-0 text-muted">
                      <IconBulb size={14} />
                    </span>
                    <span className="min-w-0 flex-1 truncate">{t(lang, 'solve.deepThinking')}</span>
                    {deepThinking ? <IconCheck size={14} className="shrink-0 text-accent" /> : null}
                  </button>
                ) : null}
              </div>
            </div>

            <div className="ml-auto flex items-center gap-1">
              {voice.supported ? (
                <button
                  type="button"
                  data-action="agent-mic"
                  aria-pressed={voice.listening}
                  aria-label={t(lang, voice.listening ? 'solve.rec' : 'solve.mic')}
                  {...voice.buttonHandlers}
                  title={t(lang, 'solve.micTitle')}
                  className={`relative inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-sm border-0 p-0 transition-[color,background-color,transform] duration-100 ease-out active:scale-[0.97] motion-reduce:active:scale-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
                    voice.listening
                      ? 'bg-destructive-soft text-destructive-foreground'
                      : 'bg-transparent text-muted hover:bg-elevated hover:text-foreground'
                  }`}
                >
                  <IconMic size={14} />
                  {voice.listening ? (
                    <span
                      className="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-destructive"
                      aria-hidden="true"
                    />
                  ) : null}
                </button>
              ) : null}
              {isAgentActive ? (
                <Button
                  tone="quiet"
                  size="sm"
                  data-agent-send-now
                  aria-label={t(lang, 'agent.sendNow')}
                  title={`${t(lang, 'agent.sendNow')} (Alt+Enter)`}
                  className="w-7 !px-0"
                  disabled={busyStart || !draft.trim()}
                  onClick={() => void submitAgentPrompt(undefined, undefined, 'now')}
                >
                  <IconBolt size={14} />
                </Button>
              ) : null}
              <Button
                tone="accent"
                size="md"
                data-agent-send
                aria-label={t(lang, isAgentActive ? 'agent.queue' : 'agent.run')}
                title={isAgentActive ? `${t(lang, 'agent.queue')} (Enter)` : t(lang, 'agent.run')}
                className="w-8 !px-0"
                disabled={
                  busyStart ||
                  isSolveRunning ||
                  (!draft.trim() && !shots.shots.length && !attachedTabs.length && !uploadedFiles.length)
                }
                onClick={handleComposerSubmit}
              >
                <span className="relative flex h-4 w-4 items-center justify-center">
                  <span
                    className={`absolute inset-0 flex items-center justify-center transition-opacity duration-[120ms] motion-reduce:transition-none ${
                      busyStart || isSolveRunning ? 'opacity-0' : 'opacity-100'
                    }`}
                  >
                    {isAgentActive ? <IconQueue size={14} /> : <IconSend size={14} />}
                  </span>
                  <span
                    className={`absolute inset-0 flex items-center justify-center transition-opacity duration-[120ms] motion-reduce:transition-none ${
                      busyStart || isSolveRunning ? 'opacity-100' : 'opacity-0'
                    }`}
                  >
                    <Spinner />
                  </span>
                </span>
              </Button>
            </div>
          </div>
        </div>

        {isAgentActive ? (
          <p className="m-0 pt-1.5 text-2xs text-subtle">{t(lang, 'agent.steeringHint')}</p>
        ) : null}

        <UsageLine usage={effectiveUsage} price={effectivePrice} model={effectiveModel} uiLanguage={lang} />
      </div>
    </div>
  );
}
