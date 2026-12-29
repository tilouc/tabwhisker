// markdown, katex, and highlighted code blocks styled with lines, not heavy boxes.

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
import { IconCheck, IconCopy } from '~/app/components/icons';
import { toCsv } from '~/shared/csv';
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
    <div className="code-block">
      <div className="code-head">
        <span>{language}</span>
        <button
          type="button"
          onClick={copy}
          className={`say${copied ? ' ok' : ''}`}
          aria-label={t(lang, copied ? 'md.copiedAria' : 'md.copyAria')}
        >
          {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
          <span>{t(lang, copied ? 'md.copied' : 'md.copy')}</span>
        </button>
      </div>
      <pre ref={ref}>{children}</pre>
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

export { toCsv };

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
    return <span className="soft" style={{ fontSize: '12.5px' }}>{t(lang, 'md.imageBlocked')}</span>;
  }
  if (!loaded) {
    return (
      <button
        type="button"
        data-remote-image
        onClick={() => setLoaded(true)}
        className="key sm"
        style={{ margin: '6px 0' }}
        title={t(lang, 'md.showImageTitle', { host })}
      >
        <span>{t(lang, 'md.showImage', { host })}</span>
        {alt ? <small>{alt}</small> : null}
      </button>
    );
  }
  return (
    <img
      src={safe}
      alt={alt ?? ''}
      referrerPolicy="no-referrer"
      loading="lazy"
      style={{ maxHeight: '260px', maxWidth: '100%', borderRadius: '10px', margin: '8px 0' }}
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
    <div className="table-wrap">
      <div className="table-actions">
        <button type="button" data-table-copy onClick={copyTsv} className={`say${copied ? ' ok' : ''}`}>
          {t(lang, copied ? 'md.copied' : 'md.copy')}
        </button>
        <button type="button" data-table-csv onClick={saveCsv} className="say">
          {t(lang, 'md.csv')}
        </button>
      </div>
      <div className="table-scroll">
        <table ref={tableRef}>{children}</table>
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

const REMARK_PLUGINS = [remarkGfm, remarkMath];
const REHYPE_PLUGINS = [
  [rehypeKatex, KATEX_OPTIONS] as [typeof rehypeKatex, typeof KATEX_OPTIONS],
  rehypeHighlightLite,
];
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
        return <span className="soft">{inner}</span>;
      }
      const host = linkHost(safe);
      const labelText = flattenReactText(inner);
      const showHost = Boolean(host && !textNamesHost(labelText, host));
      return (
        <a href={safe} target="_blank" rel="noreferrer noopener" title={safe}>
          {inner}
          {showHost ? <span className="link-host">({host})</span> : null}
        </a>
      );
    },
  };
  COMPONENTS_BY_LANG.set(lang, map);
  return map;
}

function Markdown({
  children,
  uiLanguage = 'en',
}: {
  children: string;
  uiLanguage?: UiLanguage;
  streaming?: boolean;
}): JSX.Element {
  return (
    <div className="tw-prose">
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        components={markdownComponentsFor(uiLanguage)}
      >
        {children}
      </ReactMarkdown>
    </div>
  );
}

export default memo(Markdown);
