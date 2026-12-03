// answers come back as markdown with latex and code in them, so all three are
// rendered: katex for the maths, highlight.js for the code, and a copy button
// on every block, because copying the code is the whole point of a code answer.

import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { rehypeHighlightLite } from './highlight';

function CodeBlock({ children }: { children: ReactNode }): JSX.Element {
  const ref = useRef<HTMLPreElement>(null);
  const timerRef = useRef<number | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const copy = useCallback(() => {
    const text = ref.current?.textContent ?? '';
    if (!text) return;
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        if (timerRef.current !== null) window.clearTimeout(timerRef.current);
        timerRef.current = window.setTimeout(() => setCopied(false), 1400);
      },
      () => setCopied(false),
    );
  }, []);

  return (
    <div className="group relative my-2">
      <pre
        ref={ref}
        className="m-0 overflow-x-auto rounded-lg border border-border bg-canvas px-3 py-2.5 font-mono text-[11.5px] leading-relaxed text-foreground"
      >
        {children}
      </pre>
      <button
        type="button"
        onClick={copy}
        className={`absolute top-1.5 right-1.5 cursor-pointer rounded-md border px-2 py-0.5 text-[10.5px] leading-tight transition-all duration-150 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-soft ${
          copied
            ? 'border-success bg-success-soft text-success-foreground opacity-100'
            : 'border-border bg-surface/95 text-muted opacity-0 hover:border-border-strong hover:text-foreground group-hover:opacity-100'
        }`}
        aria-label={copied ? 'copied to clipboard' : 'copy this code'}
      >
        {copied ? 'copied' : 'copy'}
      </button>
    </div>
  );
}

function Markdown({ children }: { children: string }): JSX.Element {
  return (
    <div className="tw-prose text-foreground">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex, rehypeHighlightLite]}
        components={{
          pre: ({ children: inner }) => <CodeBlock>{inner}</CodeBlock>,
          a: ({ children: inner, href }) => (
            <a href={href} target="_blank" rel="noreferrer noopener">
              {inner}
            </a>
          ),
        }}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}

export default memo(Markdown);
