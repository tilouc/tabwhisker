// answers come back as markdown with latex and code in them, so all three are
// rendered: katex for the maths, highlight.js for the code, and a copy button
// on every block, because copying the code is the whole point of a code answer.

import 'katex/dist/katex.min.css';
import {
  isValidElement,
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import type { Element, Root, Text } from 'hast';
import { visit } from 'unist-util-visit';
import { IconCheck, IconCopy } from '~/app/components/icons';
import { t, type UiLanguage } from '~/shared/i18n';
import { rehypeHighlightLite } from './highlight';

function codeLanguageLabel(children: ReactNode): string {
  if (!isValidElement<{ className?: unknown }>(children)) return 'code';
  const cls = children.props.className;
  const list = Array.isArray(cls) ? cls.join(' ') : typeof cls === 'string' ? cls : '';
  const match = /(?:^|\s)language-([a-z0-9_+-]+)/i.exec(list);
  return match ? match[1]!.toLowerCase() : 'code';
}

function CodeBlock({
  children,
  lang,
}: {
  children: ReactNode;
  lang: UiLanguage;
}): JSX.Element {
  const ref = useRef<HTMLPreElement>(null);
  const timerRef = useRef<number | null>(null);
  const [copied, setCopied] = useState(false);
  const language = codeLanguageLabel(children);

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
    <div className="my-2 overflow-hidden rounded-md border border-border bg-elevated">
      <div className="flex h-7 items-center justify-between border-b border-border px-2.5">
        <span className="font-mono text-2xs lowercase text-subtle">{language}</span>
        <button
          type="button"
          onClick={copy}
          className={`inline-flex h-6 cursor-pointer items-center gap-1 rounded-sm border-0 bg-transparent px-1.5 font-mono text-2xs leading-none transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 focus-visible:ring-offset-surface ${
            copied ? 'text-success-foreground' : 'text-muted hover:bg-elevated-hover hover:text-foreground'
          }`}
          aria-label={t(lang, copied ? 'md.copiedAria' : 'md.copyAria')}
        >
          {copied ? <IconCheck size={14} className="h-3 w-3" /> : <IconCopy size={14} className="h-3 w-3" />}
          <span>{t(lang, copied ? 'md.copied' : 'md.copy')}</span>
        </button>
      </div>
      <pre
        ref={ref}
        className="m-0 overflow-x-auto px-3 py-2.5 font-mono text-xs leading-relaxed text-foreground"
      >
        {children}
      </pre>
    </div>
  );
}

const ALLOWED_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

export function safeMarkdownHref(href: string | undefined): string | null {
  if (!href) return null;
  const trimmed = href.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_LINK_PROTOCOLS.has(parsed.protocol)) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

/** returns the real punycode host for an http(s) URL, or null for mailto/invalid. */
export function linkHost(href: string): string | null {
  try {
    const parsed = new URL(href);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.host.toLowerCase() || null;
  } catch {
    return null;
  }
}

/** true when the visible link label already identifies the real destination host. */
export function textNamesHost(visibleText: string, host: string): boolean {
  const cleanText = visibleText.trim().toLowerCase();
  const cleanHost = host.toLowerCase().replace(/^www\./, '');
  if (!cleanText || !cleanHost) return false;
  return cleanText.includes(cleanHost);
}

function flattenReactText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(flattenReactText).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return flattenReactText(node.props.children);
  return '';
}

/** RFC-4180 CSV serializer with spreadsheet-formula neutralization. */
export function toCsv(rows: readonly (readonly string[])[]): string {
  return rows
    .map((row) =>
      row
        .map((raw) => {
          const clean = String(raw ?? '').replace(/\r?\n/g, ' ').trim();
          const safe = /^[=+@\t\r]|^-(?![0-9.])/.test(clean) ? `'${clean}` : clean;
          return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
        })
        .join(','),
    )
    .join('\n');
}

function RemoteImage({
  src,
  alt,
  lang,
}: {
  src?: string;
  alt?: string;
  lang: UiLanguage;
}): JSX.Element {
  const [loaded, setLoaded] = useState(false);
  const safe = safeMarkdownHref(src);
  const host = safe ? linkHost(safe) : null;
  if (!safe || !host) {
    return <span className="font-mono text-2xs text-subtle">{t(lang, 'md.imageBlocked')}</span>;
  }
  if (!loaded) {
    return (
      <button
        type="button"
        data-remote-image
        onClick={() => setLoaded(true)}
        className="my-1 inline-flex cursor-pointer items-center gap-1.5 rounded-sm border border-border bg-elevated px-2 py-1 font-mono text-2xs text-muted transition-colors hover:border-border-strong hover:text-foreground"
        title={t(lang, 'md.showImageTitle', { host })}
      >
        <span>{t(lang, 'md.showImage', { host })}</span>
        {alt ? <span className="max-w-[160px] truncate text-subtle">· {alt}</span> : null}
      </button>
    );
  }
  return (
    <img
      src={safe}
      alt={alt ?? ''}
      referrerPolicy="no-referrer"
      loading="lazy"
      className="my-1.5 max-h-64 max-w-full rounded-sm border border-border"
    />
  );
}

function TableBlock({
  children,
  lang,
}: {
  children: ReactNode;
  lang: UiLanguage;
}): JSX.Element {
  const tableRef = useRef<HTMLTableElement>(null);
  const [copied, setCopied] = useState(false);

  const readRows = useCallback((): string[][] => {
    const table = tableRef.current;
    if (!table) return [];
    const out: string[][] = [];
    for (const tr of Array.from(table.querySelectorAll('tr'))) {
      const cells = Array.from(tr.querySelectorAll('th, td')).map((c) =>
        (c.textContent ?? '').replace(/\s+/g, ' ').trim(),
      );
      if (cells.length) out.push(cells);
    }
    return out;
  }, []);

  const copyTsv = useCallback(() => {
    const rows = readRows();
    if (!rows.length) return;
    const tsv = rows.map((r) => r.join('\t')).join('\n');
    void navigator.clipboard.writeText(tsv).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1400);
      },
      () => setCopied(false),
    );
  }, [readRows]);

  const saveCsv = useCallback(() => {
    const rows = readRows();
    if (!rows.length) return;
    const csv = toCsv(rows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tabwhisker-table-${Date.now().toString(36)}.csv`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [readRows]);

  return (
    <div className="my-2 overflow-hidden rounded-md border border-border bg-canvas">
      <div className="flex items-center justify-end gap-1 border-b border-border bg-elevated px-2 py-1">
        <button
          type="button"
          data-table-copy
          onClick={copyTsv}
          className="cursor-pointer rounded-sm border border-border bg-surface px-1.5 py-0.5 font-mono text-2xs text-muted transition-colors hover:border-border-strong hover:text-foreground"
        >
          {t(lang, copied ? 'md.copied' : 'md.copy')}
        </button>
        <button
          type="button"
          data-table-csv
          onClick={saveCsv}
          className="cursor-pointer rounded-sm border border-border bg-surface px-1.5 py-0.5 font-mono text-2xs text-muted transition-colors hover:border-border-strong hover:text-foreground"
        >
          {t(lang, 'md.csv')}
        </button>
      </div>
      <div className="overflow-x-auto">
        <table ref={tableRef} className="w-full border-collapse text-xs">
          {children}
        </table>
      </div>
    </div>
  );
}

const KATEX_OPTIONS = {
  trust: false,
  strict: false,
  throwOnError: false,
  maxExpand: 200,
  maxSize: 20,
} as const;

// module-scoped plugin lists & cached per-locale component maps keep references
// stable across stream ticks so <CodeBlock> instances never remount.
const REMARK_PLUGINS = [remarkGfm, remarkMath];
const REHYPE_PLUGINS = [[rehypeKatex, KATEX_OPTIONS] as [typeof rehypeKatex, typeof KATEX_OPTIONS], rehypeHighlightLite];
const COMPONENTS_BY_LANG = new Map<UiLanguage, Components>();

function markdownComponentsFor(lang: UiLanguage): Components {
  const cached = COMPONENTS_BY_LANG.get(lang);
  if (cached) return cached;
  const map: Components = {
    pre: ({ children: inner }) => <CodeBlock lang={lang}>{inner}</CodeBlock>,
    table: ({ children: inner }) => <TableBlock lang={lang}>{inner}</TableBlock>,
    img: ({ src, alt }) => <RemoteImage src={src} alt={alt} lang={lang} />,
    a: ({ children: inner, href }) => {
      const safe = safeMarkdownHref(href);
      if (!safe) {
        return <span className="text-muted underline decoration-dotted">{inner}</span>;
      }
      const host = linkHost(safe);
      const labelText = flattenReactText(inner);
      const showHost = Boolean(host && !textNamesHost(labelText, host));
      return (
        <a href={safe} target="_blank" rel="noreferrer noopener" title={safe}>
          {inner}
          {showHost ? (
            <span className="ml-1 font-mono text-2xs text-subtle no-underline">({host})</span>
          ) : null}
        </a>
      );
    },
  };
  COMPONENTS_BY_LANG.set(lang, map);
  return map;
}

function rehypeStreamTail(tailClass: string, tailLength: number) {
  return (tree: Root): void => {
    let targetParent: { children: (Element | Text | Root['children'][number])[] } | null = null;
    let targetIndex = -1;
    let targetText = '';

    visit(tree, 'text', (node: Text, index, parent) => {
      if (!parent || typeof index !== 'number' || !node.value.trim()) return;
      if (parent.type === 'element' && (parent.tagName === 'code' || parent.tagName === 'pre')) return;
      targetParent = parent as { children: Root['children'] };
      targetIndex = index;
      targetText = node.value;
    });

    if (!targetParent || targetIndex < 0 || targetText.length === 0) return;
    const splitAt = Math.max(0, targetText.length - tailLength);
    const head = targetText.slice(0, splitAt);
    const tail = targetText.slice(splitAt);
    const span: Element = {
      type: 'element',
      tagName: 'span',
      properties: { className: [tailClass] },
      children: [{ type: 'text', value: tail }],
    };
    const nextNodes: (Text | Element)[] = head ? [{ type: 'text', value: head }, span] : [span];
    (targetParent as { children: Root['children'] }).children.splice(targetIndex, 1, ...nextNodes);
  };
}

function Markdown({
  children,
  uiLanguage = 'en',
  streaming = false,
}: {
  children: string;
  uiLanguage?: UiLanguage;
  streaming?: boolean;
}): JSX.Element {
  const prevLenRef = useRef(0);
  const tickRef = useRef(0);

  let tailLen = 0;
  if (streaming && children.length > prevLenRef.current) {
    tailLen = Math.min(28, Math.max(4, children.length - prevLenRef.current));
    tickRef.current += 1;
  }
  prevLenRef.current = streaming ? children.length : 0;

  const tailClass = tickRef.current % 2 === 0 ? 'tw-stream-chunk-a' : 'tw-stream-chunk-b';
  const rehypePlugins =
    streaming && tailLen > 0
      ? [...REHYPE_PLUGINS, [rehypeStreamTail, tailClass, tailLen] as [typeof rehypeStreamTail, string, number]]
      : REHYPE_PLUGINS;

  return (
    <div className="tw-prose text-foreground">
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={rehypePlugins}
        components={markdownComponentsFor(uiLanguage)}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}

export default memo(Markdown);
