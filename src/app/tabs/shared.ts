// Shared helpers for the Ask tab and unit tests.

import { chatPrompt, withPageContext } from '~/llm/prompts';
import { redactTextForAi, type MemoryStore } from '~/shared/memory';
import type { RuntimeMessage, TabContext, TabContextReply } from '~/shared/protocol';
import { aiNotesText, type Settings } from '~/shared/settings';
import type { Turn } from '~/shared/types';
import { textPart } from '~/shared/types';

export interface AskConversationEntry {
  role: 'user' | 'assistant';
  text: string;
}

export interface PreparedAskRequest {
  system: string;
  turns: Turn[];
}

/**
 * Fetches readable text for the window's own tab through the service worker.
 * The panel never talks directly to the content script.
 */
export async function fetchCurrentPageContext(): Promise<TabContextReply> {
  try {
    const reply = (await chrome.runtime.sendMessage({
      type: 'read-tab-context',
    } satisfies RuntimeMessage)) as TabContextReply | undefined;
    if (!reply) {
      return { ok: false, error: 'could not read tab content.' };
    }
    return reply;
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : 'could not read tab content.',
    };
  }
}

/**
 * Builds the system prompt and turns for an `ask` question.
 * - Redacts saved emails, phones, addresses, and long answers from the page
 *   title, url, and text before sending to the AI.
 * - Sends the page text only once, attached to the latest question.
 * - Keeps prior questions and answers without repeating previous page text.
 * - Includes `aiNotes` on every question when provided.
 */
export function prepareAskRequest(input: {
  question: string;
  priorEntries: readonly AskConversationEntry[];
  page: Pick<TabContext, 'title' | 'url' | 'text'> | null;
  memory: MemoryStore;
  settings: Pick<Settings, 'replyLanguage' | 'aiNotes'>;
}): PreparedAskRequest {
  const { question, priorEntries, page, memory, settings } = input;
  const redactedPage = page
    ? {
        title: redactTextForAi(page.title, memory),
        url: redactTextForAi(page.url, memory),
        text: redactTextForAi(page.text, memory),
      }
    : null;

  const turns: Turn[] = [
    ...priorEntries.map((entry) => ({
      role: entry.role,
      parts: [textPart(entry.text)],
    })),
    {
      role: 'user' as const,
      parts: [
        textPart(
          withPageContext(question, redactedPage, {
            notes: aiNotesText(settings),
          }),
        ),
      ],
    },
  ];

  const system = chatPrompt({ replyLanguage: settings.replyLanguage });

  return { system, turns };
}
