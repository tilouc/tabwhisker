// Lazy wrapper around the heavy Markdown + KaTeX + highlight.js renderer so
// opening the floating window parses zero math/syntax-highlighting code until
// an answer is actually displayed.

import { lazy, memo, Suspense } from 'react';
import type { UiLanguage } from '~/shared/i18n';

let loadPromise: Promise<typeof import('./markdown')> | null = null;

function loadMarkdown(): Promise<typeof import('./markdown')> {
  if (!loadPromise) loadPromise = import('./markdown');
  return loadPromise;
}

/** warms the markdown/katex/highlight chunk in the background once a run starts. */
export function preloadMarkdown(): void {
  void loadMarkdown();
}

const LazyMarkdownInner = lazy(loadMarkdown);

function LazyMarkdown({
  children,
  uiLanguage = 'en',
  streaming = false,
}: {
  children: string;
  uiLanguage?: UiLanguage;
  streaming?: boolean;
}): JSX.Element {
  return (
    <Suspense fallback={<div className="tw-prose whitespace-pre-wrap text-foreground">{children}</div>}>
      <LazyMarkdownInner uiLanguage={uiLanguage} streaming={streaming}>
        {children}
      </LazyMarkdownInner>
    </Suspense>
  );
}

export default memo(LazyMarkdown);
