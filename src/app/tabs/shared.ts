// Shared helpers used by the Chat tab and unit tests so panel utilities
// stay defined once instead of copy-pasted across large components.

import type { Shot } from '~/app/state/shots';
import { chatPrompt, withAttachedTabs, withFieldSnapshot } from '~/llm/prompts';
import type { AutofillScope, DomSnapshot } from '~/shared/autofill';
import { t, type UiLanguage } from '~/shared/i18n';
import type { RuntimeMessage, SnapshotReply, TabContext } from '~/shared/protocol';
import {
  emptyMemoryStore,
  emptyTabFilledValues,
  redactSnapshotForAi,
  redactTextForAi,
  stripMemoryMatchedFields,
  topLevelDomain,
  type MemoryStore,
  type TabFilledValues,
} from '~/shared/memory';
import { aiNotesText, type Settings } from '~/shared/settings';
import { evaluatePageSafety } from '~/shared/site-guard';
import type { PersistedQueuedShot } from '~/shared/tab-session';
import { textPart, type Part, type Turn } from '~/shared/types';

export function toPersistedShots(items: Shot[]): PersistedQueuedShot[] {
  return items.map((s) => ({
    id: s.id,
    dataUrl: s.dataUrl,
    base64: s.base64,
    ...(s.somBase64 ? { somBase64: s.somBase64 } : {}),
    bytes: s.bytes,
    ...(s.cropped ? { cropped: true } : {}),
    ...(s.snappedText ? { snappedText: s.snappedText } : {}),
  }));
}

export function samePageUrl(a: string, b: string): boolean {
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    return ua.origin === ub.origin && ua.pathname === ub.pathname;
  } catch {
    return a === b;
  }
}

export async function fetchLiveSnapshot(
  scope: AutofillScope = 'viewport',
): Promise<DomSnapshot | null> {
  try {
    const reply = (await chrome.runtime.sendMessage({
      type: 'snapshot-page',
      scope,
    } satisfies RuntimeMessage)) as SnapshotReply | undefined;
    return reply?.ok ? reply.snapshot : null;
  } catch {
    return null;
  }
}

export interface ChatFollowUpEntry {
  role: 'user' | 'assistant';
  text: string;
  modelText?: string;
}

export interface ChatUploadedFile {
  name: string;
  content: string;
}

export interface ChatFollowUpOptions {
  overrideShots?: Shot[];
  visibleText?: string;
  promptText?: string;
  skipAutofill?: boolean;
  preserveComposer?: boolean;
}

export interface PreparedChatFollowUp {
  visibleUserText: string;
  system: string;
  turns: Turn[];
  activeSnapshot: DomSnapshot | null;
  includeAutofill: boolean;
  includeSpatial: boolean;
  isFullPage: boolean;
}

/**
 * Builds the system prompt, turns, and safety-gated page context for a chat
 * question or follow-up. Always includes visible page text when the page is
 * allowed — even on plain articles with no form fields and on cloud providers.
 */
export async function prepareChatFollowUp(input: {
  text: string;
  activeShots: Shot[];
  activeTabs: TabContext[];
  activeFiles: ChatUploadedFile[];
  priorEntries: ChatFollowUpEntry[];
  shotParts: (shots: Shot[], options?: { useSom?: boolean }) => Part[];
  mode: 'solve' | 'autofill';
  activeAutofillScope: AutofillScope;
  settings: Pick<
    Settings,
    | 'autofillMode'
    | 'blockedDomains'
    | 'replyLanguage'
    | 'aiNotes'
  >;
  memory?: MemoryStore;
  filledValues?: TabFilledValues;
  latestSnapshot: () => DomSnapshot | null;
  fetchSnapshot: (scope: AutofillScope) => Promise<DomSnapshot | null>;
  lang: UiLanguage;
  options?: ChatFollowUpOptions;
}): Promise<PreparedChatFollowUp> {
  const {
    text,
    activeShots,
    activeTabs,
    activeFiles,
    priorEntries,
    shotParts,
    mode,
    activeAutofillScope,
    settings,
    latestSnapshot,
    fetchSnapshot,
    lang,
    options,
  } = input;

  const scope: AutofillScope = activeAutofillScope ?? 'page';
  const isFullPage = scope === 'page';

  let activeSnapshot: DomSnapshot | null = null;
  if (!options?.skipAutofill) {
    activeSnapshot = latestSnapshot() ?? (await fetchSnapshot(scope));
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
      if (!safety.allowed || !safety.allowCapture) {
        activeSnapshot = null;
      }
    }
  }

  const allowAutofillFields =
    !options?.skipAutofill && (mode === 'autofill' || settings.autofillMode !== 'off');
  const includeAutofill = Boolean(activeSnapshot?.fields.length) && allowAutofillFields;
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
            ? t(lang, 'chat.useAttachedTab')
            : t(lang, 'chat.lookAtScreenshot')))) + contextSuffix;

  const promptBase =
    options?.promptText ??
    (text ||
      (activeFiles.length
        ? 'Inspect the attached file(s) and respond.'
        : activeTabs.length
          ? 'Use the attached reference tab context.'
          : 'Inspect this screenshot and respond.'));
  const memory = input.memory ?? emptyMemoryStore();
  const filledValues = input.filledValues ?? emptyTabFilledValues();
  const redactedSnappedContext = snappedContext
    ? redactTextForAi(snappedContext, memory, filledValues)
    : '';
  const redactedTabs = activeTabs.map((tab) => ({
    ...tab,
    title: redactTextForAi(tab.title, memory, filledValues),
    url: redactTextForAi(tab.url, memory, filledValues),
    text: redactTextForAi(tab.text, memory, filledValues),
  }));
  const promptWithSnap = redactedSnappedContext
    ? `${promptBase}\n\nSelected element text:\n${redactedSnappedContext}`
    : promptBase;
  const filesBlock = activeFiles
    .map((file) => `Attached file (${file.name}):\n${file.content}`)
    .join('\n\n');
  const promptWithFiles = filesBlock ? `${promptWithSnap}\n\n${filesBlock}` : promptWithSnap;
  const promptWithTabs = withAttachedTabs(promptWithFiles, redactedTabs);

  const notesForAi = includeAutofill ? aiNotesText(settings) : '';
  const domain = topLevelDomain(activeSnapshot?.url);
  const redactedSnapshot = activeSnapshot
    ? redactSnapshotForAi(
        includeAutofill
          ? stripMemoryMatchedFields(activeSnapshot, memory, {
              topLevelDomain: domain,
              allowMemory: true,
            })
          : { ...activeSnapshot, fields: [] },
        memory,
        filledValues,
      )
    : null;
  const promptText = withFieldSnapshot(
    promptWithTabs,
    !options?.skipAutofill ? redactedSnapshot : null,
    {
      includePageText: !options?.skipAutofill,
      profile: notesForAi,
    },
  );

  const turns: Turn[] = [
    ...priorEntries.map((entry) => ({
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

  const system = chatPrompt({
    replyLanguage: settings.replyLanguage,
    includeAutofill,
    includeSpatial,
  });

  return {
    visibleUserText,
    system,
    turns,
    activeSnapshot: redactedSnapshot ?? activeSnapshot,
    includeAutofill,
    includeSpatial,
    isFullPage,
  };
}
