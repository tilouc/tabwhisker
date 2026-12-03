// answers come back as markdown with latex and code in them, so all three are
// rendered: katex for the maths, highlight.js for the code, and a copy button
// on every block, because copying the code is the whole point of a code answer.

import { memo, useCallback, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { rehypeHighlightLite } from './highlight';

function CodeBlock({ children }: { children: ReactNode }): JSX.Element {
  const ref = useRef<HTMLPreElement>(null);
  const [copied, setCopied] = useState(false);

  const copy = useCallback(() => {
    const text = ref.current?.textContent ?? '';
    if (!text) return;
    void navigator.clipboard.writeText(text).then(
      () => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1400);
      },
      () => setCopied(false),
    );
  }, []);

  return (
    <div className="group relative my-2">
      <pre ref={ref} className="tw-pre">
        {children}
      </pre>
      <button
        type="button"
        onClick={copy}
        className="tw-copy"
        aria-label={copied ? 'copied' : 'copy this code'}
      >
        {copied ? 'copied' : 'copy'}
      </button>
    </div>
  );
}

function Markdown({ children }: { children: string }): JSX.Element {
  return (
    <div className="tw-prose">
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
