// the unified chat tab: combines direct page tools (solve, full-page &
// viewport autofill, screenshot, circle-to-select, @tab picker, file uploads,
// summarize page, polish draft, csv, and translate) — powered by chrome's free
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
  Note,
  Spinner,
  ThinkingDisclosure,
  UsageLine,
} from '~/app/components/bits';
import {
  IconBulb,
  IconCamera,
  IconCheck,
  IconClose,
  IconCopy,
  IconCrop,
  IconPlus,
  IconSend,
  IconTrash,
  IconUpload,
  IconWand,
} from '~/app/components/icons';
import Markdown, { preloadMarkdown } from '~/app/components/lazy-markdown';
import { ShotStrip } from '~/app/components/shots';
import { AttachedTabStrip, TabPickerMenuItem } from '~/app/components/tab-picker';
import {
  fetchLiveSnapshot,
  prepareChatFollowUp,
  samePageUrl,
  toPersistedShots,
} from '~/app/tabs/shared';
import { useAutofill } from '~/app/state/autofill';
import { useRun } from '~/app/state/run';
import { useSettings } from '~/app/state/settings';
import { useShots, type Shot } from '~/app/state/shots';
import {
  checkChromeAiAvailability,
  CHROME_AI_DOWNLOAD_MESSAGE,
} from '~/llm/chrome-ai';
import { fastModelFor, modelFor, providerReadiness, supportsEffort } from '~/llm/models';
import {
  AUTOFILL_FULL_PAGE_WITHOUT_NOTE,
  AUTOFILL_WITHOUT_NOTE,
  autofillPrompt,
  SOLVE_WITHOUT_NOTE,
  solvePrompt,
  solveWithNote,
  withAttachedTabs,
  withFieldSnapshot,
} from '~/llm/prompts';
import { runStream } from '~/llm/stream';
import {
  extractAutofillPlan,
  extractPartialAutofillPlan,
  formatAutofillPlanContext,
  summarizeAutofillResult,
  type AutofillScope,
  type DomSnapshot,
} from '~/shared/autofill';
import { extractGuidance, extractGuidanceMarks } from '~/shared/guidance';
import { t } from '~/shared/i18n';
import {
  LAST_AUTOFILL_CONTEXT_KEY,
  type ChromeAiProxyReply,
  type FilledValuesReply,
  type LastAutofillContext,
  type RuntimeMessage,
  type TabContext,
  type TopDomainReply,
  type UiCommand,
} from '~/shared/protocol';
import {
  buildMemoryPlan,
  emptyTabFilledValues,
  loadMemory,
  redactSnapshotForAi,
  redactTextForAi,
  stripMemoryMatchedFields,
  topLevelDomain,
  type TabFilledValues,
} from '~/shared/memory';
import { aiNotesText } from '~/shared/settings';
import { formatShortcutDisplay } from '~/shared/shortcuts';
import { detectAbusiveUserPrompt, evaluatePageSafety } from '~/shared/site-guard';
import {
  emptySolveSession,
  patchTabSession,
  type SolveSessionState,
} from '~/shared/tab-session';
import { textPart, type Turn } from '~/shared/types';

export interface SolveHandle {
  run(command: UiCommand): void;
}

export interface ChatSeed {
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

export function ChatTab({
  active = true,
  tabId = null,
  seed,
  initialState,
  onThinkingChange,
  onOpenSettings,
  register,
  headerCard,
}: {
  active?: boolean;
  tabId?: number | null;
  seed?: ChatSeed;
  initialState?: SolveSessionState;
  onThinkingChange?: (thinking: boolean) => void;
  onOpenSettings?: () => void;
  register?(handle: SolveHandle | null): void;
  headerCard?: React.ReactNode;
}): JSX.Element {
  const { settings, keys, chromeAiStatus, update } = useSettings();
  const lang = settings.uiLanguage;

  const [draft, setDraft] = useState(() => initialState?.note ?? '');
  const [chatError, setChatError] = useState<string | null>(null);

  // Integrated Solve / Autofill / Screenshot / Circle state
  const shots = useShots(lang, initialState?.shots);
  const run = useRun();
  const autofill = useAutofill(settings);
  const readiness = providerReadiness(
    keys,
    settings.provider,
    settings.provider === 'custom' ? settings.customBaseUrl : undefined,
    chromeAiStatus,
  );
  const aiReady = readiness.status === 'ready';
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
  const [mode, setMode] = useState<'solve' | 'autofill'>(
    () => initialState?.mode ?? 'solve',
  );
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [circling, setCircling] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [draggingFiles, setDraggingFiles] = useState(false);

  const bodyRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const toolsAnchorRef = useRef<HTMLDivElement>(null);
  const initialSolveIdsRef = useRef<Set<number>>(
    new Set((initialState?.entries ?? []).map((entry) => entry.id)),
  );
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

  const model = modelFor(settings.models, settings.provider);
  const isSolveRunning = run.status === 'running';
  const liveSolveText = isSolveRunning ? run.text : '';
  const hasSolveThread = entries.length > 0;
  const hasAnyContent = Boolean(answer || liveSolveText || hasSolveThread);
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
  const toolBadgeCount = attachedTabs.length + uploadedFiles.length;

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
  const effectiveUsage = run.usage;
  const effectiveModel = run.model ?? model;
  const effectivePrice = run.price;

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
      setChatError(null);
      let nextTextCount = uploadedFiles.length;
      const addedText: UploadedFile[] = [];

      for (const file of files) {
        if (file.type.startsWith('image/')) {
          await addImageFile(file);
          continue;
        }
        if (isTextUploadFile(file)) {
          if (nextTextCount >= MAX_UPLOADED_FILES) {
            setChatError(t(lang, 'shots.limit', { max: MAX_UPLOADED_FILES }));
            break;
          }
          if (file.size > MAX_TEXT_FILE_BYTES) {
            setChatError(t(lang, 'solve.uploadTooLarge'));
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
        setChatError(t(lang, 'solve.uploadUnsupported'));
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
  const {
    presentPlan,
    previewPlan,
    showMessage: showAutofillMessage,
    apply: applyAutofill,
    reset: resetAutofill,
  } = autofill;

  const fetchTabFilledValues = useCallback(async (): Promise<TabFilledValues> => {
    try {
      const reply = (await chrome.runtime.sendMessage({
        type: 'get-filled-values',
      } satisfies RuntimeMessage)) as FilledValuesReply | undefined;
      return reply?.ok ? reply.filled : emptyTabFilledValues();
    } catch {
      return emptyTabFilledValues();
    }
  }, []);

  const fetchTopDomain = useCallback(async (fallbackUrl?: string): Promise<string | null> => {
    try {
      const reply = (await chrome.runtime.sendMessage({
        type: 'get-top-domain',
      } satisfies RuntimeMessage)) as TopDomainReply | undefined;
      if (reply?.ok && reply.domain) return reply.domain;
    } catch {
      // fall through
    }
    return topLevelDomain(fallbackUrl);
  }, []);

  const formatMemoryStatus = useCallback(
    (readyCount: number, unknownCount: number): string => {
      if (readyCount <= 0) return t(lang, 'memory.nothingFound');
      if (unknownCount > 0) {
        return t(lang, readyCount === 1 ? 'memory.readyOneUnknown' : 'memory.readyUnknown', {
          count: readyCount,
          unknown: unknownCount,
        });
      }
      return t(lang, readyCount === 1 ? 'memory.readyOne' : 'memory.ready', { count: readyCount });
    },
    [lang],
  );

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
    activeAutofillScope: 'page',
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
  }, [tabId, entries, answer, mode, attachedTabs, shots.shots]);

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

  // Listen to worker broadcasts: Chrome AI proxy and circle-to-select.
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
        void addCroppedShot(message.dataUrl, message.rect, {
          snapshot: message.snapshot ?? null,
          ...(message.snappedText ? { snappedText: message.snappedText } : {}),
        });
        return undefined;
      }

      if (message.type === 'chrome-ai-proxy-abort') {
        if (tabId === null || message.tabId === tabId) {
          abortActiveProxies();
        }
        return undefined;
      }

      if (message.type === 'chrome-ai-proxy') {
        if (tabId !== null && message.tabId !== tabId) return undefined;
        const controller = new AbortController();
        proxyControllersRef.current.add(controller);
        void (async () => {
          try {
            const avail = await checkChromeAiAvailability();
            if (avail === 'unavailable') {
              sendResponse({
                ok: false,
                error: t(lang, 'header.chromeAiUnavailable'),
                code: 'unavailable',
              } satisfies ChromeAiProxyReply);
              return;
            }
            let text = '';
            for await (const event of runStream({
              ...message.request,
              signal: controller.signal,
            })) {
              if (event.type === 'text') text += event.text;
              else if (event.type === 'error') {
                if (event.message === CHROME_AI_DOWNLOAD_MESSAGE) {
                  sendResponse({
                    ok: false,
                    error: t(lang, 'header.chromeAiDownload'),
                    code: 'downloadable',
                  } satisfies ChromeAiProxyReply);
                } else {
                  sendResponse({ ok: false, error: event.message } satisfies ChromeAiProxyReply);
                }
                return;
              }
            }
            sendResponse({ ok: true, text } satisfies ChromeAiProxyReply);
          } catch (err) {
            const msg = err instanceof Error ? err.message : t(lang, 'header.chromeAiUnavailable');
            sendResponse({ ok: false, error: msg } satisfies ChromeAiProxyReply);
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
  }, [abortActiveProxies, active, addCroppedShot, lang, tabId]);

  // Hydrate recent headless autofill (Alt+C / right-click) so user can follow up cleanly.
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
        const summaryLine =
          ctx.status ||
          (ctx.summary
            ? t(lang, 'chat.autofillLine', { summary: ctx.summary })
            : t(lang, 'chat.autofillCompleted'));
        setAnswer(summaryLine);
        appendEntries(
          {
            role: 'user',
            text: t(lang, 'chat.autofillFullPage'),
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

  // Auto-scroll timeline as replies arrive.
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [entries.length, run.text, isSolveRunning]);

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

  const runMemoryFill = useCallback(async () => {
    if (isSolveRunning || shots.busy || autofill.busy) return;
    setChatError(null);
    resetAutofill();
    lastMarksSig.current = '';
    chrome.runtime.sendMessage({ type: 'clear-guidance' } satisfies RuntimeMessage).catch(() => {});

    if (settings.autofillMode === 'off') {
      showAutofillMessage(t(lang, 'settings.modeHint.off'), 'info', 0);
      return;
    }

    const liveSnap = await fetchLiveSnapshot('page');
    if (!liveSnap) {
      showAutofillMessage(t(lang, 'memory.nothingFound'), 'info', 0);
      return;
    }

    const safety = evaluatePageSafety({
      url: liveSnap.url,
      title: liveSnap.title,
      pageText: liveSnap.pageText,
      fields: liveSnap.fields,
      hasCaptchaFrame: liveSnap.hasCaptchaFrame,
      hasPasswordOnlyForm: liveSnap.hasPasswordOnlyForm,
      blockedDomains: settings.blockedDomains,
    });
    if (!safety.allowAutofill) {
      showAutofillMessage(safety.reason ?? t(lang, 'header.protectedFallback'), 'bad', 0);
      return;
    }

    const [freshMemory, domain] = await Promise.all([
      loadMemory(),
      fetchTopDomain(liveSnap.url),
    ]);
    const result = buildMemoryPlan(liveSnap, freshMemory, {
      topLevelDomain: domain,
      allowMemory: safety.allowSiteCache,
    });

    if (result.hasCardFieldInForm) {
      showAutofillMessage(t(lang, 'memory.cardBlocked'), 'bad', 0);
      return;
    }

    const status = formatMemoryStatus(result.readyCount, result.unknownCount);
    if (result.readyCount === 0 || !result.plan) {
      showAutofillMessage(status, 'info', result.unknownCount);
      return;
    }

    setMode('autofill');
    void presentPlan(result.plan, {
      source: 'memory',
      focusFirst: false,
      status,
      statusTone: 'good',
      unknownCount: result.unknownCount,
    });
  }, [
    isSolveRunning,
    shots.busy,
    autofill.busy,
    settings.autofillMode,
    settings.blockedDomains,
    resetAutofill,
    showAutofillMessage,
    fetchTopDomain,
    formatMemoryStatus,
    presentPlan,
    lang,
  ]);

  const runSolveTask = useCallback(
    async (trigger: 'solve' | 'autofill' | 'autofill-ai' = 'solve') => {
      if (trigger === 'autofill') {
        await runMemoryFill();
        return;
      }
      if (isSolveRunning || shots.busy) return;
      const isAutofill = trigger === 'autofill-ai';
      const scope: AutofillScope = isAutofill ? 'page' : 'viewport';
      const isFullPage = isAutofill;
      const wantSnapshot =
        isAutofill || settings.autofillMode !== 'off' || settings.provider === 'chrome-ai';
      const typedNote = draft.trim();
      const abuseBlock = detectAbusiveUserPrompt(typedNote);
      if (abuseBlock) {
        setChatError(abuseBlock);
        return;
      }

      const [freshMemory, filledValues] = await Promise.all([
        loadMemory(),
        fetchTabFilledValues(),
      ]);

      // Never take an automatic screenshot. An image goes to the AI only if the user took or added it.
      const activeShots: Shot[] = shots.shots;
      let activeSnapshot: DomSnapshot | null = wantSnapshot ? latestSnapshot() : null;
      if (wantSnapshot && (!activeSnapshot || (isFullPage && activeSnapshot.scope !== 'page'))) {
        activeSnapshot = await fetchLiveSnapshot(scope);
      }

      if (activeSnapshot) {
        const safety = evaluatePageSafety({
          url: activeSnapshot.url,
          title: activeSnapshot.title,
          pageText: activeSnapshot.pageText,
          fields: activeSnapshot.fields,
          hasCaptchaFrame: activeSnapshot.hasCaptchaFrame,
          hasPasswordOnlyForm: activeSnapshot.hasPasswordOnlyForm,
          blockedDomains: settings.blockedDomains,
        });
        if (isAutofill ? !safety.allowAutofill : !safety.allowCapture) {
          showAutofillMessage(safety.reason ?? t(lang, 'header.protectedFallback'), 'bad', 0);
          return;
        }
      }

      setMode(isAutofill ? 'autofill' : 'solve');
      setChatError(null);
      resetAutofill();
      lastMarksSig.current = '';
      chrome.runtime.sendMessage({ type: 'clear-guidance' } satisfies RuntimeMessage).catch(() => {});

      if (isAutofill && activeSnapshot?.hasCardFieldInForm) {
        showAutofillMessage(t(lang, 'memory.cardBlocked'), 'bad', 0);
        return;
      }

      const domain = await fetchTopDomain(activeSnapshot?.url);
      const safeSnapshot = activeSnapshot
        ? redactSnapshotForAi(
            isAutofill
              ? stripMemoryMatchedFields(activeSnapshot, freshMemory, {
                  topLevelDomain: domain,
                  allowMemory: true,
                })
              : activeSnapshot,
            freshMemory,
            filledValues,
          )
        : null;

      if (isAutofill && (!safeSnapshot || safeSnapshot.fields.length === 0)) {
        showAutofillMessage(t(lang, 'memory.cantReadPage'), 'info', 0);
        return;
      }

      const includeAutofill = Boolean(safeSnapshot?.fields.length) && wantSnapshot;
      const hasFullViewportShot = activeShots.some((s) => !s.cropped);
      const includeSpatial = !isAutofill && hasFullViewportShot;
      const notesForAi = includeAutofill ? aiNotesText(settings) : '';

      const snappedContext = activeShots
        .map((s) => s.snappedText)
        .filter((txt): txt is string => Boolean(txt?.trim()))
        .join('\n');
      const redactedSnappedContext = snappedContext
        ? redactTextForAi(snappedContext, freshMemory, filledValues)
        : '';
      const redactedTabs = attachedTabs.map((tab) => ({
        ...tab,
        title: redactTextForAi(tab.title, freshMemory, filledValues),
        url: redactTextForAi(tab.url, freshMemory, filledValues),
        text: redactTextForAi(tab.text, freshMemory, filledValues),
      }));

      const baseInstruction = isAutofill
        ? isFullPage
          ? AUTOFILL_FULL_PAGE_WITHOUT_NOTE
          : AUTOFILL_WITHOUT_NOTE
        : SOLVE_WITHOUT_NOTE;
      const instructionWithSnap = redactedSnappedContext
        ? `${solveWithNote(typedNote, baseInstruction)}\n\nSelected element text:\n${redactedSnappedContext}`
        : solveWithNote(typedNote, baseInstruction);
      const instructionWithTabs = withAttachedTabs(instructionWithSnap, redactedTabs);

      const needPageTextForChromeAi = settings.provider === 'chrome-ai';
      const userText = withFieldSnapshot(
        instructionWithTabs,
        includeAutofill || needPageTextForChromeAi ? safeSnapshot : null,
        {
          includePageText: true,
          profile: notesForAi,
        },
      );

      const tabSuffix = attachedTabs.length
        ? `\n${attachedTabs.map((tab) => `@tab ${tab.title}`).join(' · ')}`
        : '';
      const visibleUserText =
        (typedNote ||
          t(lang, isAutofill ? 'memory.fillRestWithAi' : 'chat.solvePage')) + tabSuffix;

      const priorHistory: Turn[] = entriesRef.current.map((entry) => ({
        role: entry.role,
        parts: [textPart(entry.modelText ?? entry.text)],
      }));

      if (settings.provider === 'chrome-ai' && chromeAiStatus === 'unavailable') {
        onOpenSettings?.();
        return;
      }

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
        isAutofill && includeAutofill
          ? autofillPrompt({
              replyLanguage: settings.replyLanguage,
              includeAutofill: true,
            })
          : solvePrompt({
              replyLanguage: settings.replyLanguage,
              includeAutofill,
              includeSpatial,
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
        ...(isAutofill ? { effortOverride: 'low' as const } : {}),
        onRawText(rawText) {
          pushMarksIfChanged(rawText, includeSpatial);
          if (!includeAutofill) return;
          const partial = extractPartialAutofillPlan(rawText, safeSnapshot);
          if (partial) previewPlan(partial, { force: isAutofill, source: 'ai' });
        },
        onFinish(result) {
          const guidance = extractGuidance(result.rawText);
          const extracted = extractAutofillPlan(result.rawText, safeSnapshot);
          const planContext = formatAutofillPlanContext(extracted.plan);
          const displayText =
            guidance.displayText ||
            extracted.displayText ||
            result.text ||
            (planContext ? t(lang, 'chat.autofillReady', { summary: planContext }) : '');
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
            focusFirst: isFullPage && (extracted.plan?.actions.length ?? 0) > 1 ? false : isAutofill,
            source: 'ai',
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
      runMemoryFill,
      isSolveRunning,
      shots.busy,
      shots.shots,
      settings,
      keys,
      draft,
      latestSnapshot,
      resetAutofill,
      showAutofillMessage,
      fetchTabFilledValues,
      fetchTopDomain,
      attachedTabs,
      appendEntries,
      patchEntryModelText,
      shotParts,
      startRun,
      pushMarksIfChanged,
      previewPlan,
      presentPlan,
      clearLive,
      clearShots,
      chromeAiStatus,
      onOpenSettings,
      lang,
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
      if (isSolveRunning || (!hasOverrideShots && !options?.preserveComposer && shots.busy)) return;
      const text = (overrideText ?? draft).trim();
      const abuseBlock = detectAbusiveUserPrompt(text);
      if (abuseBlock) {
        setChatError(abuseBlock);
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

      if (settings.provider === 'chrome-ai' && chromeAiStatus === 'unavailable') {
        onOpenSettings?.();
        return;
      }

      const [freshMemory, filledValues] = await Promise.all([
        loadMemory(),
        fetchTabFilledValues(),
      ]);

      const prepared = await prepareChatFollowUp({
        text,
        activeShots,
        activeTabs,
        activeFiles,
        priorEntries: entriesRef.current,
        shotParts,
        mode,
        activeAutofillScope: 'page',
        settings,
        memory: freshMemory,
        filledValues,
        latestSnapshot,
        fetchSnapshot: fetchLiveSnapshot,
        lang,
        options,
      });

      appendEntries({
        role: 'user',
        text: prepared.visibleUserText,
        modelText: prepared.visibleUserText,
      });
      if (useComposerExtras) {
        setDraft('');
        setAttachedTabs([]);
        setUploadedFiles([]);
        clearShots();
      } else if (options?.overrideShots) {
        for (const shotItem of options.overrideShots) removeShot(shotItem.id);
      }
      setChatError(null);
      lastMarksSig.current = '';

      preloadMarkdown();
      await startRun({
        system: prepared.system,
        turns: prepared.turns,
        settings,
        keys,
        onRawText(rawText) {
          pushMarksIfChanged(rawText, prepared.includeSpatial);
          if (!prepared.includeAutofill) return;
          const partial = extractPartialAutofillPlan(rawText, prepared.activeSnapshot);
          if (partial) previewPlan(partial, { force: mode === 'autofill', source: 'ai' });
        },
        onFinish(result) {
          const guidance = extractGuidance(result.rawText);
          const extracted = extractAutofillPlan(result.rawText, prepared.activeSnapshot);
          const planContext = formatAutofillPlanContext(extracted.plan);
          const displayText =
            guidance.displayText ||
            extracted.displayText ||
            result.text ||
            (planContext ? t(lang, 'chat.autofillUpdated', { summary: planContext }) : '');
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

          if (prepared.includeSpatial && guidance.marks.length > 0) {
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
              focusFirst: prepared.isFullPage && extracted.plan.actions.length > 1 ? false : true,
              source: 'ai',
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
      isSolveRunning,
      shots.busy,
      shots.shots,
      draft,
      attachedTabs,
      uploadedFiles,
      mode,
      settings,
      keys,
      latestSnapshot,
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
      chromeAiStatus,
      onOpenSettings,
      lang,
    ],
  );
  sendSolveFollowUpRef.current = sendSolveFollowUp;

  const handleAutofillAction = useCallback(() => {
    if (autofill.plan && !autofill.busy) {
      void applyAutofill();
      return;
    }
    void runSolveTask('autofill');
  }, [autofill.plan, autofill.busy, applyAutofill, runSolveTask]);

  // -------------------------------------------------------------------------
  // Unified chat submit

  const handleComposerSubmit = useCallback(() => {
    void sendSolveFollowUp();
  }, [sendSolveFollowUp]);

  // Launch or seed questions passed into chat (e.g. context-menu quote or shortcut).
  useEffect(() => {
    if (!seed || seed.nonce === 0 || seed.nonce === lastSeedNonceRef.current) return;
    if (!seed.prompt.trim()) return;
    lastSeedNonceRef.current = seed.nonce;
    if (seed.autoSubmit === false) {
      setDraft(seed.prompt);
      inputRef.current?.focus();
      return;
    }
    void sendSolveFollowUpRef.current(seed.prompt);
  }, [seed]);

  const handleStopAll = useCallback(() => {
    abortActiveProxies();
    if (isSolveRunning) stopRun();
  }, [abortActiveProxies, isSolveRunning, stopRun]);

  const isModelThinking = Boolean(active && isSolveRunning && !run.text);

  useEffect(() => {
    onThinkingChange?.(isModelThinking);
  }, [isModelThinking, onThinkingChange]);

  useEffect(() => () => onThinkingChange?.(false), [onThinkingChange]);

  const handleClearAll = useCallback(() => {
    abortActiveProxies();
    resetRun();
    clearShots();
    resetAutofill();
    entriesRef.current = [];
    initialSolveIdsRef.current = new Set();
    hydratedContextAt.current = 0;
    setEntries([]);
    setAttachedTabs([]);
    setUploadedFiles([]);
    setAnswer('');
    setDraft('');
    setChatError(null);
    setCopiedId(null);
    setMode('solve');
    lastMarksSig.current = '';
    void patchTabSession(tabId, { solve: emptySolveSession() });
    chrome.runtime.sendMessage({ type: 'clear-guidance' } satisfies RuntimeMessage).catch(() => {});
    chrome.storage?.session?.remove?.(LAST_AUTOFILL_CONTEXT_KEY)?.catch?.(() => {});
  }, [abortActiveProxies, tabId, resetRun, clearShots, resetAutofill]);

  // Cmd/Ctrl+Enter applies active autofill suggestions quickly.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
        if (autofill.plan && !autofill.busy && !isSolveRunning) {
          event.preventDefault();
          void applyAutofill();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [autofill.plan, autofill.busy, isSolveRunning, applyAutofill]);

  // Register keyboard / manifest command handle (`capture`, `circle`, `cat-action`).
  useEffect(() => {
    if (!register) return;
    register({
      run(command) {
        if (command === 'capture') {
          void captureShot({ includeSnapshot: settings.autofillMode !== 'off' });
        } else if (command === 'circle') {
          void toggleCircleSelect();
        } else if (command === 'cat-action') {
          handleAutofillAction();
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
        handleComposerSubmit();
      }
    },
    [handleComposerSubmit],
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

  return (
    <div
      data-chat-tab
      onDragOver={handlePanelDragOver}
      onDragLeave={handlePanelDragLeave}
      onDrop={handlePanelDrop}
      className={`flex min-h-0 min-w-0 flex-1 flex-col bg-surface ${
        draggingFiles ? 'ring-2 ring-inset ring-accent' : ''
      }`}
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden">
      {headerCard}
      {/* Main conversation + solve answers timeline */}
      <div
        ref={bodyRef}
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overflow-x-hidden px-3 py-3"
      >
        <div className="tw-col flex flex-1 flex-col gap-3">
        {!hasAnyContent ? (
          <div className="tw-empty-state flex h-full min-h-[168px] flex-col items-center justify-center gap-4 px-2 pb-10 pt-4 text-center">
            <div
              className="tw-empty-mark flex h-14 w-14 items-center justify-center rounded-lg border border-border bg-white p-1.5"
              aria-hidden="true"
            >
              <img src="icons/logo-mark.png" alt="" className="h-full w-full object-contain" />
            </div>
            <div className="flex flex-col items-center gap-1">
              <p className="tw-display m-0 text-lg font-semibold text-foreground">
                {t(lang, 'chat.emptyTitle')}
              </p>
              <p className="tw-empty-body m-0 max-w-[300px] text-xs leading-snug text-muted">
                {t(lang, 'chat.emptyBody')}
              </p>
            </div>
          </div>
        ) : (
          <>
            {hasClearable && !isSolveRunning ? (
              <div className="flex shrink-0 items-center justify-end">
                <Button
                  tone="quiet"
                  size="sm"
                  data-chat-clear
                  aria-label={t(lang, 'chat.clear')}
                  title={t(lang, 'chat.clear')}
                  className="w-7 !px-0"
                  onClick={handleClearAll}
                >
                  <IconTrash size={14} />
                </Button>
              </div>
            ) : null}

            {/* Conversation / Solve / Autofill entries */}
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
              const isLastSolve = !isSolveRunning && entry.id === lastSolveAssistantId;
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
                      {t(lang, 'chat.autofillLine', { summary: entry.autofillSummary })}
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
                        className={`inline-flex h-6 cursor-pointer items-center gap-1 rounded-sm border-0 bg-transparent px-1.5 text-2xs text-muted transition-[color,background-color,opacity] duration-[120ms] hover:bg-elevated hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface ${
                          isLastSolve || isCopied
                            ? 'opacity-100'
                            : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                        } ${isCopied ? 'text-success-foreground' : ''}`}
                      >
                        {isCopied ? (
                          <IconCheck size={14} className="h-3 w-3 shrink-0" />
                        ) : (
                          <IconCopy size={14} className="h-3 w-3 shrink-0" />
                        )}
                        <span>{t(lang, isCopied ? 'solve.copied' : 'solve.copy')}</span>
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
                      mode === 'autofill'
                        ? t(lang, 'solve.skeletonAutofillPage')
                        : t(lang, 'solve.skeletonSolve')
                    }
                  />
                ) : null}
              </div>
            ) : null}

            {isSolveRunning ? (
              <div
                role="status"
                aria-live="polite"
                data-chat-status="running"
                className="flex items-center gap-2 pt-1 font-mono text-2xs tabular-nums text-muted"
              >
                <Spinner />
                <span>{t(lang, 'chat.running')}</span>
                <Button
                  tone="quiet"
                  size="sm"
                  data-chat-stop
                  className="ml-auto text-destructive-foreground hover:bg-destructive-soft"
                  onClick={handleStopAll}
                >
                  {t(lang, 'chat.stop')}
                </Button>
              </div>
            ) : null}
          </>
        )}
        </div>
      </div>

      {/* Notices, AutofillBar, Attached Tabs, and Queued Screenshots */}
      {chatError || shots.error || run.error ? (
        <div className="flex shrink-0 flex-col gap-1.5 px-3 pb-1.5">
          <div className="tw-col flex flex-col gap-1.5">
            {chatError ? <Note tone="bad">{chatError}</Note> : null}
            {shots.error ? <Note tone="bad">{shots.error}</Note> : null}
            {run.error ? <Note tone="bad">{run.error}</Note> : null}
          </div>
        </div>
      ) : null}

      {autofill.plan || autofill.status || autofill.canUndo ? (
        <div className="shrink-0 px-3 pb-1.5">
          <div className="tw-col">
            <AutofillBar
              autofill={autofill}
              acceptShortcut={settings.shortcuts.acceptSuggestion}
              uiLanguage={lang}
              aiReady={aiReady}
              onFillRestWithAi={() => void runSolveTask('autofill-ai')}
              onOpenMemory={onOpenSettings}
              onAddKey={onOpenSettings}
            />
          </div>
        </div>
      ) : null}

      {attachedTabs.length > 0 ? (
        <div className="shrink-0 px-3 pb-1.5">
          <div className="tw-col">
            <AttachedTabStrip
              tabs={attachedTabs}
              uiLanguage={lang}
              onRemove={(id) => setAttachedTabs((curr) => curr.filter((tab) => tab.tabId !== id))}
            />
          </div>
        </div>
      ) : null}

      {uploadedFiles.length > 0 ? (
        <div data-uploaded-files className="shrink-0 px-3 pb-1.5">
          <div className="tw-col flex flex-wrap gap-1">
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
        </div>
      ) : null}

      {shots.shots.length > 0 ? (
        <div className="shrink-0 px-3 pb-1.5">
          <div className="tw-col">
            <ShotStrip
              shots={shots.shots}
              onRemove={shots.remove}
              uiLanguage={lang}
              label={t(lang, hasSolveThread ? 'solve.shotsFollowUp' : 'solve.shotsDefault')}
            />
          </div>
        </div>
      ) : null}
      </div>

      {/* Unified bottom composer box */}
      <div className="tw-composer relative shrink-0 bg-surface px-3 pb-3 pt-2">
        <div className="tw-col">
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
            data-chat-input
            rows={2}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onComposerKeyDown}
            onPaste={handleComposerPaste}
            placeholder={t(lang, hasAnyContent ? 'chat.placeholderSteer' : 'chat.placeholder')}
            className="tw-composer-input max-h-28 min-h-[40px] w-full resize-none border-0 bg-transparent p-0 text-sm leading-[1.55] text-foreground outline-none placeholder:text-subtle"
          />
          {!aiReady && readiness.status !== 'checking' ? (
            <p className="m-0 pt-1 text-2xs text-subtle" data-chat-no-ai-hint>
              {t(lang, 'memory.chatHintNoAi')}
            </p>
          ) : null}

          <div className="tw-composer-tools mt-2 flex items-center gap-1">
            <button
              type="button"
              data-action="chat-capture"
              aria-label={t(lang, 'solve.screenshot')}
              disabled={isSolveRunning || shots.busy}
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
              data-action="chat-circle"
              aria-label={t(lang, circling ? 'solve.cancelCircle' : 'solve.circle')}
              aria-pressed={circling}
              disabled={isSolveRunning || shots.busy}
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
              data-action="chat-autofill"
              aria-label={t(lang, 'solve.autofill')}
              disabled={isSolveRunning || shots.busy || autofill.busy}
              onClick={() => {
                setToolsOpen(false);
                handleAutofillAction();
              }}
              title={t(lang, 'solve.scopePageTitle', {
                key: formatShortcutDisplay(settings.shortcuts.catAction),
              })}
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
                data-action="chat-tools"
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
                data-chat-tools-tray
                data-open={toolsOpen ? 'true' : 'false'}
                aria-hidden={!toolsOpen}
                aria-label={t(lang, 'solve.tools')}
                className="tw-popover absolute bottom-full left-0 z-30 mb-1.5 flex w-60 max-w-full flex-col gap-0.5 rounded-lg border border-border-strong bg-elevated p-1.5"
              >
                <button
                  type="button"
                  role="menuitem"
                  data-action="chat-upload"
                  aria-label={t(lang, 'solve.upload')}
                  title={t(lang, 'solve.uploadTitle')}
                  disabled={isSolveRunning || shots.busy}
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
                  disabled={isSolveRunning}
                  uiLanguage={lang}
                />

                {canAdjustEffort ? (
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={deepThinking}
                    data-action="chat-deep-thinking"
                    aria-label={t(lang, 'solve.deepThinking')}
                    title={t(lang, 'solve.deepThinkingTitle')}
                    disabled={isSolveRunning}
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
              <Button
                tone="accent"
                size="md"
                data-chat-send
                aria-label={t(lang, 'chat.run')}
                title={t(lang, 'chat.run')}
                className="w-8 !px-0"
                disabled={
                  isSolveRunning ||
                  (!draft.trim() && !shots.shots.length && !attachedTabs.length && !uploadedFiles.length)
                }
                onClick={handleComposerSubmit}
              >
                <span className="relative flex h-4 w-4 items-center justify-center">
                  <span
                    className={`absolute inset-0 flex items-center justify-center transition-opacity duration-[120ms] motion-reduce:transition-none ${
                      isSolveRunning ? 'opacity-0' : 'opacity-100'
                    }`}
                  >
                    <IconSend size={14} />
                  </span>
                  <span
                    className={`absolute inset-0 flex items-center justify-center transition-opacity duration-[120ms] motion-reduce:transition-none ${
                      isSolveRunning ? 'opacity-100' : 'opacity-0'
                    }`}
                  >
                    <Spinner />
                  </span>
                </span>
              </Button>
            </div>
          </div>
        </div>

        <UsageLine usage={effectiveUsage} price={effectivePrice} model={effectiveModel} uiLanguage={lang} />
        </div>
      </div>
    </div>
  );
}
