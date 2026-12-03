// syntax highlighting, with the language list chosen by hand.
//
// rehype-highlight defaults to every "common" grammar, which is roughly half a
// megabyte of javascript for a window that renders a code block now and then.
// this registers the languages the code-language setting offers, plus the few
// that turn up in screenshots anyway, and nothing else.

import { toText } from 'hast-util-to-text';
import { createLowlight } from 'lowlight';
import { visit } from 'unist-util-visit';
import type { Element, Parents, Root } from 'hast';

import bash from 'highlight.js/lib/languages/bash';
import c from 'highlight.js/lib/languages/c';
import cpp from 'highlight.js/lib/languages/cpp';
import csharp from 'highlight.js/lib/languages/csharp';
import css from 'highlight.js/lib/languages/css';
import go from 'highlight.js/lib/languages/go';
import java from 'highlight.js/lib/languages/java';
import javascript from 'highlight.js/lib/languages/javascript';
import json from 'highlight.js/lib/languages/json';
import kotlin from 'highlight.js/lib/languages/kotlin';
import markdown from 'highlight.js/lib/languages/markdown';
import php from 'highlight.js/lib/languages/php';
import python from 'highlight.js/lib/languages/python';
import r from 'highlight.js/lib/languages/r';
import ruby from 'highlight.js/lib/languages/ruby';
import rust from 'highlight.js/lib/languages/rust';
import sql from 'highlight.js/lib/languages/sql';
import swift from 'highlight.js/lib/languages/swift';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import yaml from 'highlight.js/lib/languages/yaml';

export const lowlight = createLowlight({
  bash,
  c,
  cpp,
  csharp,
  css,
  go,
  java,
  javascript,
  json,
  kotlin,
  markdown,
  php,
  python,
  r,
  ruby,
  rust,
  sql,
  swift,
  typescript,
  xml,
  yaml,
});

/**
 * the highlighting plugin.
 *
 * rehype-highlight would do this, but it imports lowlight's whole `common` set
 * at module scope, so the bundler cannot drop it however the plugin is
 * configured — half a megabyte of grammars for a window that shows a code
 * block now and then. this does the same job against the list above.
 */
export function rehypeHighlightLite() {
  return function transform(tree: Root): undefined {
    visit(tree, 'element', (node: Element, _index, parent: Parents | undefined) => {
      if (node.tagName !== 'code') return;
      if (!parent || parent.type !== 'element' || parent.tagName !== 'pre') return;

      const classes = Array.isArray(node.properties.className)
        ? node.properties.className.map(String)
        : [];
      if (classes.includes('no-highlight') || classes.includes('nohighlight')) return;

      const tagged = classes.find((name) => name.startsWith('language-'));
      const language = tagged?.slice('language-'.length).toLowerCase();
      const text = toText(node, { whitespace: 'pre' });
      if (!text.trim()) return;

      let result: Root | null = null;
      try {
        if (language && lowlight.registered(language)) {
          result = lowlight.highlight(language, text) as Root;
        } else if (!language) {
          // an untagged block still gets coloured, by guessing.
          result = lowlight.highlightAuto(text) as Root;
        }
      } catch {
        return;
      }
      if (!result) return;

      node.properties.className = [...new Set([...classes, 'hljs'])];
      node.children = result.children as Element['children'];
    });
  };
}
