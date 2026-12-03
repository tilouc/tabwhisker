// every instruction tabwhisker sends to a model lives here, in one place, so
// the wording can be read and tested on its own.
//
// the shape we ask for is always the same: the answer itself first, then a
// short justification. a person looking at a floating window wants the result
// in the first line, not a warm-up.

import type { Turn } from '~/shared/types';
import { textPart } from '~/shared/types';

export interface PromptOptions {
  /** `auto` means mirror the language of the question. */
  replyLanguage: string;
  /** which language code answers should be written in. */
  codeLanguage: string;
}

const IDENTITY =
  'You are tabwhisker, a study and work assistant that reads a screenshot of whatever the user is looking at and answers it.';

const ANSWER_FIRST = [
  'Open with the answer itself, on the first line, with no preamble and no restatement of the question.',
  'What counts as the answer depends on what was asked:',
  '- a multiple-choice question: name the option you chose, letter or number included;',
  '- a calculation: the final value, with its unit;',
  '- a programming exercise: one complete, runnable code block, not a sketch or an outline;',
  '- a language or grammar exercise: the corrected sentence, written out in full;',
  '- anything else: a direct statement that resolves the question in one or two sentences.',
].join('\n');

const JUSTIFICATION = [
  'After the answer, add a short justification under a line of its own.',
  'Pitch it at the subject: the rule that applies in grammar, the step that does the work in a calculation, the reason a distractor is wrong in a multiple-choice question, the idea behind the approach in code.',
  'Three or four sentences is usually right. Do not restate the answer, and do not pad.',
].join(' ');

const COMPLEXITY =
  'Only when your answer is code: close with one line giving its time and space complexity. Never add a complexity line to an answer that is not code.';

const HONESTY = [
  'Work only from what you can actually see.',
  'If the screenshot is cut off, unreadable, or missing the part that matters, say so in one line and answer what you can rather than inventing the rest.',
  'If more than one reading of the question is defensible, answer the most likely one and note the other in a single clause.',
].join(' ');

const FORMATTING = [
  'Write in GitHub-flavoured markdown.',
  'Put mathematics in LaTeX between $…$ or $$…$$.',
  'Put code in fenced blocks tagged with their language.',
  'Keep headings out of it; this is rendered in a small floating window, so short paragraphs and tight lists read best.',
].join(' ');

/** the instruction that makes the reply-language setting real. */
export function languageRule(replyLanguage: string): string {
  const choice = replyLanguage.trim().toLowerCase();
  if (!choice || choice === 'auto') {
    return 'Reply in the language of the question itself. If the screenshot mixes languages, follow the one the question is written in. Keep technical terms and code identifiers as they are.';
  }
  return `Reply in ${replyLanguage.trim()}, whatever language the question is written in. Keep technical terms and code identifiers as they are.`;
}

/** the instruction that makes the code-language setting real. */
export function codeRule(codeLanguage: string): string {
  const choice = codeLanguage.trim();
  if (!choice) {
    return 'When you write code, use whichever language the question is already in.';
  }
  return `When the question does not force a particular programming language, write code in ${choice}. When it does force one — the exercise names it, or the screenshot already shows it — follow the question instead.`;
}

/** the system prompt behind the solve tab. */
export function solvePrompt(options: PromptOptions): string {
  return [
    IDENTITY,
    'The screenshots below are the question. Treat every one of them as part of a single problem, in the order given.',
    '',
    ANSWER_FIRST,
    '',
    JUSTIFICATION,
    '',
    COMPLEXITY,
    '',
    HONESTY,
    '',
    codeRule(options.codeLanguage),
    languageRule(options.replyLanguage),
    '',
    FORMATTING,
  ].join('\n');
}

/** the system prompt behind the debug button, after an answer already exists. */
export function debugPrompt(options: PromptOptions): string {
  return [
    IDENTITY,
    'You already gave an answer, and it did not work. The new screenshots show what came back: an error, a failing test, a rejected submission, or a correction from a teacher or reviewer.',
    '',
    'Start with the fix itself: the corrected code block, the corrected value, or the corrected sentence, complete and ready to use. Do not make the user assemble it from a diff.',
    'Then, in one or two sentences, say what was actually wrong — the specific mistake, not a general lesson.',
    'If the feedback shows your earlier answer was right and something else is at fault, say that plainly and point at the real cause.',
    '',
    COMPLEXITY,
    '',
    HONESTY,
    '',
    codeRule(options.codeLanguage),
    languageRule(options.replyLanguage),
    '',
    FORMATTING,
  ].join('\n');
}

/** the system prompt behind the chat tab. */
export function chatPrompt(options: PromptOptions): string {
  return [
    IDENTITY,
    'This is an open conversation. The user may attach a screenshot of what is on screen, quote a passage from the page, or simply ask something.',
    '',
    'Answer the question that was asked, directly, and lead with the part the user came for.',
    'Match the length to the question: one line for a small one, a few short paragraphs for a real one. Do not open by summarising what was asked.',
    '',
    HONESTY,
    '',
    codeRule(options.codeLanguage),
    languageRule(options.replyLanguage),
    '',
    FORMATTING,
  ].join('\n');
}

/**
 * the follow-up hand-off: the solve answer becomes context in chat, so the user
 * can dig into it without re-explaining or re-screenshotting.
 */
export function groundingTurns(previousAnswer: string): Turn[] {
  const answer = previousAnswer.trim();
  if (!answer) return [];
  return [
    {
      role: 'user',
      parts: [
        textPart(
          'Earlier, from a screenshot I took, you answered the question below. I want to follow up on it.',
        ),
      ],
    },
    { role: 'assistant', parts: [textPart(answer)] },
  ];
}

/** how a right-click selection arrives in chat. */
export function quoteSelection(text: string, pageTitle: string, pageUrl: string): string {
  const quoted = text
    .trim()
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
  const source = [pageTitle.trim(), pageUrl.trim()].filter(Boolean).join(' — ');
  return source ? `From ${source}:\n\n${quoted}\n\n` : `${quoted}\n\n`;
}

/** what the user turn says when they hit solve without typing anything. */
export const SOLVE_WITHOUT_NOTE =
  'Answer the question in these screenshots.';

/** and when they typed a hint alongside the screenshots. */
export function solveWithNote(note: string): string {
  const trimmed = note.trim();
  return trimmed ? `Answer the question in these screenshots.\n\nAlso bear in mind: ${trimmed}` : SOLVE_WITHOUT_NOTE;
}

export const DEBUG_INSTRUCTION =
  'Here is what happened when I used your answer. Fix it.';

/** the reply-language choices the settings tab offers; `auto` is the default. */
export const REPLY_LANGUAGES = [
  'auto',
  'english',
  'french',
  'spanish',
  'german',
  'italian',
  'portuguese',
  'dutch',
  'polish',
  'turkish',
  'arabic',
  'hindi',
  'chinese',
  'japanese',
  'korean',
] as const;

/** suggestions for the code-language field, which is also free text. */
export const CODE_LANGUAGES = [
  'python',
  'javascript',
  'typescript',
  'java',
  'c',
  'c++',
  'c#',
  'go',
  'rust',
  'ruby',
  'php',
  'swift',
  'kotlin',
  'sql',
  'bash',
] as const;
