import { describe, expect, it } from 'vitest';
import {
  chatPrompt,
  codeRule,
  debugPrompt,
  groundingTurns,
  languageRule,
  quoteSelection,
  REPLY_LANGUAGES,
  solvePrompt,
  solveWithNote,
  SOLVE_WITHOUT_NOTE,
} from '~/llm/prompts';

const options = { replyLanguage: 'auto', codeLanguage: 'python' };

describe('languageRule', () => {
  it('mirrors the question when set to auto', () => {
    for (const value of ['auto', 'AUTO', '  ', '']) {
      expect(languageRule(value)).toContain('language of the question');
    }
  });

  it('forces a language when one is chosen', () => {
    const rule = languageRule('french');
    expect(rule).toContain('Reply in french');
    expect(rule).toContain('whatever language the question is written in');
    expect(rule).not.toContain('language of the question itself');
  });

  it('never lets the ui style leak into the reply language', () => {
    // the interface is lowercase on purpose; the answer is not.
    expect(languageRule('French')).toContain('Reply in French');
  });

  it('keeps identifiers alone in both modes', () => {
    expect(languageRule('auto')).toContain('code identifiers');
    expect(languageRule('german')).toContain('code identifiers');
  });

  it('covers every language the settings tab offers', () => {
    for (const language of REPLY_LANGUAGES) {
      expect(languageRule(language).length).toBeGreaterThan(40);
    }
  });
});

describe('codeRule', () => {
  it('names the preferred language', () => {
    expect(codeRule('rust')).toContain('write code in rust');
  });

  it('lets the question override the preference', () => {
    expect(codeRule('rust')).toContain('follow the question instead');
  });

  it('falls back to the language of the question when left blank', () => {
    expect(codeRule('  ')).toContain('whichever language the question is already in');
  });
});

describe('solvePrompt', () => {
  const prompt = solvePrompt(options);

  it('demands the answer before anything else', () => {
    expect(prompt).toContain('Open with the answer itself, on the first line');
    expect(prompt).toContain('no preamble');
  });

  it('spells out what an answer is for each kind of question', () => {
    expect(prompt).toContain('multiple-choice');
    expect(prompt).toContain('the final value, with its unit');
    expect(prompt).toContain('one complete, runnable code block');
    expect(prompt).toContain('the corrected sentence');
  });

  it('is not a programming-only prompt', () => {
    expect(prompt).toContain('grammar');
    expect(prompt).toContain('anything else');
  });

  it('asks for a justification sized to the subject', () => {
    expect(prompt).toContain('short justification');
    expect(prompt).toContain('Pitch it at the subject');
  });

  it('asks for complexity only when the answer is code', () => {
    expect(prompt).toContain('Only when your answer is code');
    expect(prompt).toContain('Never add a complexity line to an answer that is not code');
  });

  it('tells the model to admit an unreadable screenshot', () => {
    expect(prompt).toContain('cut off, unreadable');
  });

  it('asks for markdown, latex and fenced code', () => {
    expect(prompt).toContain('markdown');
    expect(prompt).toContain('LaTeX');
    expect(prompt).toContain('fenced blocks');
  });

  it('carries both language settings', () => {
    const custom = solvePrompt({ replyLanguage: 'spanish', codeLanguage: 'go' });
    expect(custom).toContain('Reply in spanish');
    expect(custom).toContain('write code in go');
  });

  it('treats several screenshots as one question', () => {
    expect(prompt).toContain('part of a single problem');
  });
});

describe('debugPrompt', () => {
  const prompt = debugPrompt(options);

  it('frames the new screenshots as feedback on the last answer', () => {
    expect(prompt).toContain('it did not work');
    expect(prompt).toContain('failing test');
  });

  it('leads with the corrected artefact, not a diff', () => {
    expect(prompt).toContain('Start with the fix itself');
    expect(prompt).toContain('Do not make the user assemble it from a diff');
  });

  it('allows the model to stand its ground', () => {
    expect(prompt).toContain('your earlier answer was right');
  });

  it('keeps the complexity rule conditional here too', () => {
    expect(prompt).toContain('Only when your answer is code');
  });
});

describe('chatPrompt', () => {
  const prompt = chatPrompt(options);

  it('is an open conversation, with screenshots optional', () => {
    expect(prompt).toContain('open conversation');
    expect(prompt).toContain('may attach a screenshot');
  });

  it('sizes the reply to the question', () => {
    expect(prompt).toContain('Match the length to the question');
  });

  it('does not carry the solve-only complexity rule', () => {
    expect(prompt).not.toContain('Only when your answer is code');
  });
});

describe('the three prompts together', () => {
  it('all introduce the same assistant', () => {
    for (const prompt of [solvePrompt(options), debugPrompt(options), chatPrompt(options)]) {
      expect(prompt).toContain('You are tabwhisker');
    }
  });

  it('never tell the model to help evade supervision', () => {
    const forbidden = ['exam', 'proctor', 'cheat', 'undetect', 'invisible', 'secret'];
    for (const prompt of [solvePrompt(options), debugPrompt(options), chatPrompt(options)]) {
      for (const word of forbidden) {
        expect(prompt.toLowerCase()).not.toContain(word);
      }
    }
  });
});

describe('groundingTurns', () => {
  it('hands the previous answer to chat as context', () => {
    const turns = groundingTurns('the answer is b.');
    expect(turns).toHaveLength(2);
    expect(turns[0]!.role).toBe('user');
    expect(turns[1]).toEqual({ role: 'assistant', parts: [{ kind: 'text', text: 'the answer is b.' }] });
  });

  it('is empty when there is no answer to carry', () => {
    expect(groundingTurns('')).toEqual([]);
    expect(groundingTurns('   ')).toEqual([]);
  });

  it('starts with a user turn, as every provider requires', () => {
    expect(groundingTurns('x')[0]!.role).toBe('user');
  });
});

describe('quoteSelection', () => {
  it('quotes every line and names the source', () => {
    expect(quoteSelection('one\ntwo', 'a page', 'https://example.com')).toBe(
      'From a page — https://example.com:\n\n> one\n> two\n\n',
    );
  });

  it('drops the source line when there is nothing to name', () => {
    expect(quoteSelection('hello', '', '')).toBe('> hello\n\n');
  });
});

describe('solve user turn', () => {
  it('is plain when the user typed nothing', () => {
    expect(solveWithNote('')).toBe(SOLVE_WITHOUT_NOTE);
    expect(solveWithNote('   ')).toBe(SOLVE_WITHOUT_NOTE);
  });

  it('appends a typed hint', () => {
    expect(solveWithNote('only part b')).toContain('Also bear in mind: only part b');
  });
});
