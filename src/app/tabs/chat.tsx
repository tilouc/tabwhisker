// the ask tab: pose a question, read the current page's text on demand via
// the service worker (`read-tab-context`), redact personal memory values, and
// stream the answer while keeping the conversation thread.

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { ThinkingDisclosure } from '~/app/components/bits';
import { CatMark } from '~/app/components/cat-mark';
import { IconCheck, IconCopy } from '~/app/components/icons';
import Markdown, { preloadMarkdown } from '~/app/components/lazy-markdown';
import { useRun } from '~/app/state/run';
import { useSettings } from '~/app/state/settings';
import { fetchCurrentPageContext, prepareAskRequest } from '~/app/tabs/shared';
import { CHROME_AI_DOWNLOAD_MESSAGE } from '~/llm/chrome-ai';
import { PROVIDER_LABELS, providerReadiness } from '~/llm/models';
import { t, type I18nKey } from '~/shared/i18n';
import { loadMemory } from '~/shared/memory';
import {
  detectAbusiveUserPrompt,
  type BlockedCategory,
  type PageGuardDecision,
} from '~/shared/site-guard';
import {
  patchTabSession,
  type ChatSessionState,
  type PersistedChatEntry,
} from '~/shared/tab-session';

const BLOCKED_MSG_KEY: Record<BlockedCategory, I18nKey> = {
  banking: 'blockedMsg.banking',
  crypto: 'blockedMsg.crypto',
  payments: 'blockedMsg.payments',
  auth: 'blockedMsg.auth',
  'password-manager': 'blockedMsg.password-manager',
  'government-health': 'blockedMsg.government-health',
  'cloud-admin': 'blockedMsg.cloud-admin',
  captcha: 'blockedMsg.captcha',
  prohibited: 'blockedMsg.prohibited',
  'user-blocked': 'blockedMsg.user-blocked',
};

let nextEntryId = 0;

export function ChatTab({
  active = true,
  tabId = null,
  initialState,
  pageGuard,
  chromeAiNotice,
  onDownloadChromeAi,
  onOpenSettings,
}: {
  active?: boolean;
  tabId?: number | null;
  initialState?: ChatSessionState;
  pageGuard: PageGuardDecision | null;
  chromeAiNotice?: boolean;
  onDownloadChromeAi?: () => void;
  onOpenSettings?: () => void;
}): JSX.Element {
  const { settings, keys, chromeAiStatus, chromeAiChecking } = useSettings();
  const lang = settings.uiLanguage;

  const [draft, setDraft] = useState(() => initialState?.draft ?? '');
  const [entries, setEntries] = useState<PersistedChatEntry[]>(() => {
    const initial = initialState?.entries ?? [];
    for (const entry of initial) {
      if (entry.id > nextEntryId) nextEntryId = entry.id;
    }
    return initial;
  });
  const [chatError, setChatError] = useState<string | null>(null);
  const [readingPage, setReadingPage] = useState(false);
  const [runtimeBlockedCategory, setRuntimeBlockedCategory] = useState<BlockedCategory | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);
  const [catTap, setCatTap] = useState(false);

  const run = useRun();
  const isRunning = run.status === 'running' || readingPage;
  const isModelThinking = run.status === 'running' && !run.text;
  const hasAnyContent = entries.length > 0 || isRunning || Boolean(run.text);

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const catTapTimerRef = useRef<number | null>(null);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;

  const isBlockedByGuard = Boolean(pageGuard && (!pageGuard.allowed || !pageGuard.allowCapture));
  const effectiveBlockedCategory = pageGuard?.blockedCategory ?? runtimeBlockedCategory;
  const isBlockedPage = isBlockedByGuard || runtimeBlockedCategory !== null;
  const blockedMessage = isBlockedPage
    ? t(
        lang,
        effectiveBlockedCategory
          ? BLOCKED_MSG_KEY[effectiveBlockedCategory]
          : 'header.protectedFallback',
      )
    : null;

  useEffect(() => {
    if (isBlockedByGuard) return;
    setRuntimeBlockedCategory(null);
  }, [pageGuard?.allowed, pageGuard?.allowCapture, isBlockedByGuard]);

  useEffect(() => {
    if (!active) return;
    preloadMarkdown();
  }, [active]);

  useEffect(
    () => () => {
      if (catTapTimerRef.current !== null) window.clearTimeout(catTapTimerRef.current);
    },
    [],
  );

  // Persist entries (questions & answers only — never page text) immediately on change.
  const firstEntriesRender = useRef(true);
  useEffect(() => {
    if (firstEntriesRender.current) {
      firstEntriesRender.current = false;
      return;
    }
    void patchTabSession(tabId, { chat: { entries } });
  }, [tabId, entries]);

  // Persist draft with a short debounce.
  const firstDraftRender = useRef(true);
  useEffect(() => {
    if (firstDraftRender.current) {
      firstDraftRender.current = false;
      return;
    }
    const timer = window.setTimeout(() => {
      void patchTabSession(tabId, { chat: { draft } });
    }, 150);
    return () => window.clearTimeout(timer);
  }, [tabId, draft]);

  // Keep conversation scrolled to the latest line while streaming.
  useEffect(() => {
    const el = bodyRef.current;
    if (!el || !hasAnyContent) return;
    el.scrollTop = el.scrollHeight;
  }, [entries.length, run.text, run.reasoning, readingPage, hasAnyContent]);

  const pulseCatTap = useCallback(() => {
    if (catTapTimerRef.current !== null) window.clearTimeout(catTapTimerRef.current);
    setCatTap(false);
    requestAnimationFrame(() => {
      setCatTap(true);
      catTapTimerRef.current = window.setTimeout(() => {
        catTapTimerRef.current = null;
        setCatTap(false);
      }, 220);
    });
  }, []);

  const handleStop = useCallback(() => {
    setReadingPage(false);
    run.stop();
  }, [run]);

  const handleClear = useCallback(() => {
    run.reset();
    setEntries([]);
    setDraft('');
    setChatError(null);
    setRuntimeBlockedCategory(null);
    void patchTabSession(tabId, { chat: { entries: [], draft: '' } });
    inputRef.current?.focus();
  }, [run, tabId]);

  const copyEntry = useCallback((id: number, text: string) => {
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopiedId(id);
        window.setTimeout(() => {
          setCopiedId((current) => (current === id ? null : current));
        }, 1400);
      },
      () => setCopiedId(null),
    );
  }, []);

  const readiness = providerReadiness(
    keys,
    settings.provider,
    settings.customBaseUrl,
    chromeAiStatus,
  );
  const aiReady = readiness.status === 'ready';

  const handleAsk = useCallback(async () => {
    const question = draft.trim();
    if (!question || isRunning) return;

    if (isBlockedPage) {
      setChatError(null);
      return;
    }

    const abuseError = detectAbusiveUserPrompt(question);
    if (abuseError) {
      setChatError(abuseError);
      return;
    }

    if (settings.provider === 'chrome-ai' && chromeAiStatus === 'unavailable') {
      setChatError(t(lang, 'header.chromeAiUnavailable'));
      return;
    }
    if (
      settings.provider === 'chrome-ai' &&
      (chromeAiStatus === 'downloadable' || chromeAiStatus === 'downloading')
    ) {
      setChatError(CHROME_AI_DOWNLOAD_MESSAGE);
      return;
    }
    if (!aiReady && readiness.status !== 'checking') {
      setChatError(`no api key for ${PROVIDER_LABELS[settings.provider]} yet — add one in settings.`);
      return;
    }

    setChatError(null);
    setReadingPage(true);

    const ctx = await fetchCurrentPageContext();
    setReadingPage(false);

    if (!ctx.ok) {
      if (ctx.blockedCategory) {
        setRuntimeBlockedCategory(ctx.blockedCategory);
        return;
      }
      setChatError(ctx.error);
      return;
    }

    const freshMemory = await loadMemory();
    const priorEntries = entriesRef.current.map((entry) => ({
      role: entry.role,
      text: entry.text,
    }));
    const { system, turns } = prepareAskRequest({
      question,
      priorEntries,
      page: ctx.tab,
      memory: freshMemory,
      settings,
    });

    const userEntry: PersistedChatEntry = {
      id: (nextEntryId += 1),
      role: 'user',
      text: question,
    };
    setEntries((curr) => [...curr, userEntry]);
    setDraft('');
    pulseCatTap();

    await run.start({
      system,
      turns,
      settings,
      keys,
      onFinish(result) {
        const assistantEntry: PersistedChatEntry = {
          id: (nextEntryId += 1),
          role: 'assistant',
          text: result.text,
          ...(result.reasoning ? { reasoning: result.reasoning } : {}),
        };
        setEntries((curr) => [...curr, assistantEntry]);
        run.clearLive();
      },
    });
  }, [
    aiReady,
    chromeAiStatus,
    draft,
    isBlockedPage,
    isRunning,
    keys,
    lang,
    pulseCatTap,
    readiness.status,
    run,
    settings,
  ]);

  const onComposerKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        void handleAsk();
      }
    },
    [handleAsk],
  );

  let lastAssistantId: number | null = null;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (entries[i]!.role === 'assistant') {
      lastAssistantId = entries[i]!.id;
      break;
    }
  }

  return (
    <div data-chat-tab className="view-ask" style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      <div className="body" ref={bodyRef}>
        <div className="col">
          {chromeAiNotice && onDownloadChromeAi ? (
            <div className="status-line soft" data-chrome-ai-note="download" style={{ marginBottom: '12px' }}>
              <span className="status-text">{t(lang, 'header.chromeAiDownload')}</span>
              <button
                type="button"
                className="key sm"
                data-action="download-chrome-ai"
                disabled={chromeAiChecking}
                onClick={onDownloadChromeAi}
              >
                {t(lang, 'header.chromeAiDownloadAction')}
              </button>
            </div>
          ) : null}

          {!hasAnyContent ? (
            isBlockedPage ? (
              <div className="here" data-field-state="blocked">
                <p className="status-line bad" data-site-blocked-banner role="alert">
                  <span className="status-text">{blockedMessage}</span>
                </p>
              </div>
            ) : (
              <div className="here" data-ask-empty>
                <p className="soft">{t(lang, 'ask.fallbackBody')}</p>
              </div>
            )
          ) : (
            <>
              {isBlockedPage ? (
                <p className="status-line bad" data-site-blocked-banner role="alert">
                  <span className="status-text">{blockedMessage}</span>
                </p>
              ) : null}

              {entries.map((entry) => {
                if (entry.role === 'user') {
                  return (
                    <div key={`ce-${entry.id}`} className="me">
                      {entry.text}
                    </div>
                  );
                }
                const isLast = !isRunning && entry.id === lastAssistantId;
                const isCopied = copiedId === entry.id;
                return (
                  <div key={`ce-${entry.id}`} className="cat-says">
                    {entry.reasoning ? (
                      <ThinkingDisclosure reasoning={entry.reasoning} uiLanguage={lang} />
                    ) : null}
                    {entry.text ? <Markdown uiLanguage={lang}>{entry.text}</Markdown> : null}
                    {entry.text ? (
                      <div className="cat-actions">
                        <button
                          type="button"
                          data-action={isLast ? 'copy-answer' : undefined}
                          aria-label={t(lang, isCopied ? 'md.copiedAria' : 'solve.copy')}
                          title={t(lang, isCopied ? 'solve.copied' : 'solve.copy')}
                          onClick={() => copyEntry(entry.id, entry.text)}
                          className={`say${isCopied ? ' ok visible' : isLast ? ' visible' : ' quiet-hover'}`}
                        >
                          {isCopied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                          <span>{t(lang, isCopied ? 'solve.copied' : 'solve.copy')}</span>
                        </button>
                      </div>
                    ) : null}
                  </div>
                );
              })}

              {isRunning || run.text ? (
                <div className="cat-says">
                  {run.reasoning ? (
                    <ThinkingDisclosure
                      reasoning={run.reasoning}
                      streaming={run.status === 'running' && !run.text}
                      uiLanguage={lang}
                    />
                  ) : null}
                  {run.text ? <Markdown uiLanguage={lang}>{run.text}</Markdown> : null}
                  {isRunning ? (
                    <div
                      role="status"
                      aria-live="polite"
                      data-chat-status="running"
                      className="status-line soft"
                      style={{ marginTop: run.text ? '8px' : 0 }}
                    >
                      <span className="status-text">
                        {!run.text ? t(lang, 'solve.skeletonSolve') : t(lang, 'chat.running')}
                      </span>
                      <button
                        type="button"
                        className="key sm"
                        data-chat-stop
                        onClick={handleStop}
                      >
                        {t(lang, 'chat.stop')}
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </>
          )}

          {chatError ? (
            <div className="status-line bad" role="alert" data-tone="bad">
              <span className="status-text">{chatError}</span>
              {(chatError === t(lang, 'header.chromeAiUnavailable') || !aiReady) && onOpenSettings ? (
                <button type="button" className="say" onClick={onOpenSettings}>
                  {t(lang, 'tab.settings')}
                </button>
              ) : null}
            </div>
          ) : null}

          {run.error ? (
            <div className="status-line bad" role="alert" data-tone="bad">
              <span className="status-text">{run.error}</span>
              {onOpenSettings ? (
                <button type="button" className="say" onClick={onOpenSettings}>
                  {t(lang, 'tab.settings')}
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      <footer className="ledge">
        <div className="in">
          <div style={{ position: 'relative' }}>
            <CatMark accent={settings.accent} tap={catTap} wait={isModelThinking} />

            <div className="box">
              <textarea
                ref={inputRef}
                data-chat-input
                rows={2}
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={onComposerKeyDown}
                placeholder={t(lang, hasAnyContent ? 'chat.placeholderSteer' : 'chat.placeholder')}
                aria-label={t(lang, hasAnyContent ? 'chat.placeholderSteer' : 'chat.placeholder')}
              />

              <div className="tools">
                {entries.length > 0 && !isRunning ? (
                  <button
                    type="button"
                    className="say"
                    data-chat-clear
                    onClick={handleClear}
                  >
                    {t(lang, 'chat.clear')}
                  </button>
                ) : null}

                <button
                  type="button"
                  className="key"
                  data-chat-send
                  disabled={isRunning || isBlockedPage || !draft.trim()}
                  onClick={() => void handleAsk()}
                >
                  {t(lang, 'chat.run')}
                </button>
              </div>
            </div>
          </div>

          {!aiReady && readiness.status !== 'checking' && hasAnyContent ? (
            <p className="box-hint" data-chat-no-ai-hint>
              {t(lang, 'memory.chatHintNoAi')}
            </p>
          ) : null}
        </div>
      </footer>
    </div>
  );
}
