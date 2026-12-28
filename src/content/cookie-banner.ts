// Top-frame cookie banner detector (open shadow roots included, iframes ignored).
// Never mutates page DOM or inline styles. Verified CMP list lives in `.scratch/cookies.md`.

import {
  KNOWN_CMP_RULES,
  evaluateGenericBanner,
  isAllowedRejectHref,
  isClearRefuseButtonText,
  isCookieBannerText,
  isExcludedPopupText,
  isForbiddenButtonText,
  isPayOrAcceptText,
  isSureRefuseButtonText,
} from './cookie-banner-rules';

export interface FoundCookieBanner {
  /** the visual banner box that tips and falls (never mutated with inline styles). */
  container: HTMLElement;
  /** the real refuse button inside the banner (clicked once after the fall). */
  refuseButton: HTMLElement;
  /** matched rule id (`onetrust`, `cookiebot`, ..., `klaro`, or `generic`). */
  source: string;
}

export interface IncrementalBannerScanInput {
  hostEl: Element | null;
  addedNodes: Iterable<Element>;
  styleChangedNodes: Iterable<Element>;
  hiddenCandidates: Set<HTMLElement>;
}

const CLICKABLE_SELECTOR = 'button, [role="button"], input[type="button"], input[type="submit"], a';
const FILLABLE_SELECTOR = 'input, textarea, select, [contenteditable="true"], [contenteditable=""]';
const ALLOWED_INPUT_TYPES = new Set(['checkbox', 'radio', 'hidden', 'button', 'submit', 'reset', 'image']);
const HEADING_SELECTOR = 'h1, h2, h3, h4, h5, h6, [role="heading"]';
const DIALOG_SELECTOR = 'dialog[open], [role="dialog"], [role="alertdialog"]';
const GENERIC_BOX_SELECTOR = 'div, section, aside, footer, form, dialog, [role="dialog"], [role="alertdialog"]';
const MAX_SHADOW_DEPTH = 4;
const MAX_HIDDEN_CANDIDATES = 60;
const COMBINED_CMP_CONTAINER_SELECTOR = KNOWN_CMP_RULES.map((r) => r.container).join(', ');

function isInsideOwnHost(el: Element, hostEl: Element | null, hostId = 'tabwhisker-host'): boolean {
  if (hostEl && (el === hostEl || hostEl.contains(el))) return true;
  let cur: Element | null = el;
  while (cur) {
    if (cur.id === hostId) return true;
    cur = cur.parentElement;
  }
  return false;
}

function getButtonLabel(el: HTMLElement): string {
  if (el instanceof HTMLInputElement) {
    return (el.value || el.getAttribute('aria-label') || el.getAttribute('title') || '').trim();
  }
  return (
    el.innerText ||
    el.textContent ||
    el.getAttribute('aria-label') ||
    el.getAttribute('title') ||
    ''
  )
    .replace(/\s+/g, ' ')
    .trim();
}

function getBoxAttributes(el: HTMLElement): string {
  const cls = typeof el.className === 'string' ? el.className : '';
  const aria = el.getAttribute('aria-label') ?? '';
  return `${el.id} ${cls} ${aria}`.trim();
}

function isControlEnabled(el: HTMLElement): boolean {
  if (el instanceof HTMLButtonElement || el instanceof HTMLInputElement) {
    if (el.disabled) return false;
  }
  return el.getAttribute('aria-disabled') !== 'true';
}

function isSelfRendered(el: HTMLElement, cs: CSSStyleDeclaration): boolean {
  if (el.hidden) return false;
  if (el.getAttribute('aria-hidden') === 'true') return false;
  if (el instanceof HTMLDialogElement && !el.open) return false;
  if (cs.display === 'none' || cs.visibility === 'hidden') return false;
  const op = Number.parseFloat(cs.opacity);
  if (Number.isFinite(op) && op <= 0.05) return false;
  return true;
}

function isAncestorsRendered(el: HTMLElement, ownStyle?: CSSStyleDeclaration): boolean {
  let cur: Node | null = el;
  let first = true;
  while (cur) {
    if (cur instanceof HTMLElement) {
      const cs =
        first && ownStyle
          ? ownStyle
          : (cur.ownerDocument?.defaultView ?? window).getComputedStyle(cur);
      first = false;
      if (!isSelfRendered(cur, cs)) return false;
      cur = cur.parentNode;
    } else if (cur instanceof ShadowRoot) {
      cur = cur.host;
    } else {
      break;
    }
  }
  return true;
}

/**
 * true while the banner box is still rendered in the page (independent of our
 * own `element.animate()` translateY transform that pushes it off-screen).
 */
export function isBannerStillPresent(container: HTMLElement): boolean {
  if (!container.isConnected) return false;
  if (!isAncestorsRendered(container)) return false;
  if (container.offsetWidth < 8 || container.offsetHeight < 8) {
    const rect = container.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) return false;
  }
  return true;
}

function isVisibleBannerBox(el: HTMLElement, ownStyle?: CSSStyleDeclaration): boolean {
  if (!el.isConnected) return false;
  if (!isAncestorsRendered(el, ownStyle)) return false;
  const rect = el.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (rect.width < 160 || rect.height < 40) return false;
  if (rect.bottom <= 0 || rect.top >= vh || rect.right <= 0 || rect.left >= vw) return false;
  return true;
}

function isVisibleButton(el: HTMLElement): boolean {
  if (!isControlEnabled(el)) return false;
  if (!isAncestorsRendered(el)) return false;
  const rect = el.getBoundingClientRect();
  return rect.width >= 16 && rect.height >= 16;
}

function isSafeRefuseTarget(btn: HTMLElement, pageUrl: string): boolean {
  if (!isVisibleButton(btn)) return false;
  const label = getButtonLabel(btn);
  if (isPayOrAcceptText(label)) return false;
  if (isForbiddenButtonText(label)) return false;
  if (btn instanceof HTMLAnchorElement) {
    const rawHref = btn.getAttribute('href');
    if (!isAllowedRejectHref(rawHref, pageUrl)) return false;
  }
  return true;
}

function collectTextWithOpenShadows(root: Element | ShadowRoot, maxChars = 4000): string {
  const parts: string[] = [];
  let len = 0;
  const walk = (node: Element | ShadowRoot, depth: number): void => {
    if (len >= maxChars || depth > MAX_SHADOW_DEPTH) return;
    if (node instanceof Element) {
      const tag = node.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') return;
      if (node.shadowRoot) {
        walk(node.shadowRoot, depth + 1);
      }
      for (const child of node.childNodes) {
        if (len >= maxChars) return;
        if (child.nodeType === Node.TEXT_NODE) {
          const t = (child.nodeValue ?? '').trim();
          if (t) {
            parts.push(t);
            len += t.length + 1;
          }
        } else if (child instanceof Element) {
          walk(child, depth);
        }
      }
    } else {
      for (const child of node.children) {
        walk(child, depth);
      }
    }
  };
  walk(root, 0);
  return parts.join(' ').slice(0, maxChars);
}

function collectVisibleClickables(root: Element | ShadowRoot): HTMLElement[] {
  const found: HTMLElement[] = [];
  const walk = (scope: Element | ShadowRoot, depth: number): void => {
    if (depth > MAX_SHADOW_DEPTH) return;
    for (const node of scope.querySelectorAll(CLICKABLE_SELECTOR)) {
      if (!(node instanceof HTMLElement)) continue;
      if (!isVisibleButton(node)) continue;
      found.push(node);
    }
    for (const child of scope.querySelectorAll('div, section, aside, footer, header, span')) {
      if (child.shadowRoot) {
        walk(child.shadowRoot, depth + 1);
      }
    }
  };
  walk(root, 0);
  return found;
}

function hasVisibleFillableField(root: Element | ShadowRoot): boolean {
  const walk = (scope: Element | ShadowRoot, depth: number): boolean => {
    if (depth > MAX_SHADOW_DEPTH) return false;
    for (const node of scope.querySelectorAll(FILLABLE_SELECTOR)) {
      if (!(node instanceof HTMLElement)) continue;
      if (node instanceof HTMLInputElement) {
        const type = (node.type || 'text').trim().toLowerCase();
        if (ALLOWED_INPUT_TYPES.has(type)) continue;
      }
      const role = (node.getAttribute('role') || '').trim().toLowerCase();
      if (role === 'switch' || role === 'checkbox') continue;
      if (!isAncestorsRendered(node)) continue;
      const rect = node.getBoundingClientRect();
      if (rect.width >= 16 && rect.height >= 12) return true;
    }
    for (const child of scope.querySelectorAll('div, section, aside, footer, header, span')) {
      if (child.shadowRoot && walk(child.shadowRoot, depth + 1)) return true;
    }
    return false;
  };
  return walk(root, 0);
}

function extractFirstHeading(root: Element | ShadowRoot): string {
  const heading = root.querySelector(HEADING_SELECTOR);
  if (heading instanceof HTMLElement) {
    return (heading.innerText || heading.textContent || '').replace(/\s+/g, ' ').trim();
  }
  if (root instanceof Element && root.shadowRoot) {
    const inner = root.shadowRoot.querySelector(HEADING_SELECTOR);
    if (inner instanceof HTMLElement) {
      return (inner.innerText || inner.textContent || '').replace(/\s+/g, ' ').trim();
    }
  }
  return '';
}

function rememberHiddenCandidate(hiddenCandidates: Set<HTMLElement> | undefined, el: HTMLElement): void {
  if (!hiddenCandidates || hiddenCandidates.size >= MAX_HIDDEN_CANDIDATES) return;
  hiddenCandidates.add(el);
}

function pickVisualContainerForCmp(host: HTMLElement): HTMLElement {
  // For shadow-DOM or 0×0 wrapper CMPs (e.g. Usercentrics, Didomi), pick the inner
  // fixed/sticky/dialog box so `element.animate()` tips the visible card.
  const rect = host.getBoundingClientRect();
  if (rect.width >= 160 && rect.height >= 40) return host;
  const searchRoot: ParentNode = host.shadowRoot ?? host;
  for (const el of searchRoot.querySelectorAll(GENERIC_BOX_SELECTOR)) {
    if (!(el instanceof HTMLElement)) continue;
    const cs = window.getComputedStyle(el);
    if (cs.position === 'fixed' || cs.position === 'sticky' || el.matches(DIALOG_SELECTOR)) {
      if (isVisibleBannerBox(el, cs)) return el;
    }
  }
  return host;
}

function scanKnownCmpsInRoot(
  root: Document | ShadowRoot,
  hostEl: Element | null,
  pageUrl: string,
  hiddenCandidates?: Set<HTMLElement>,
): FoundCookieBanner | null {
  let anyKnown: NodeListOf<Element>;
  try {
    anyKnown = root.querySelectorAll(COMBINED_CMP_CONTAINER_SELECTOR);
  } catch {
    return null;
  }
  if (!anyKnown.length) return null;

  for (const rule of KNOWN_CMP_RULES) {
    let matches: NodeListOf<Element>;
    try {
      matches = root.querySelectorAll(rule.container);
    } catch {
      continue;
    }
    for (const node of matches) {
      if (!(node instanceof HTMLElement)) continue;
      if (isInsideOwnHost(node, hostEl)) continue;
      const visual = pickVisualContainerForCmp(node);
      const visualCs = window.getComputedStyle(visual);
      if (!isVisibleBannerBox(visual, visualCs)) {
        rememberHiddenCandidate(hiddenCandidates, node);
        continue;
      }

      const textRoot = rule.openShadow && node.shadowRoot ? node.shadowRoot : node;
      const text = collectTextWithOpenShadows(textRoot);
      if (isPayOrAcceptText(text)) continue;
      if (visual !== node) {
        const visualText = collectTextWithOpenShadows(visual);
        if (isPayOrAcceptText(visualText)) continue;
      }

      const searchRoot = rule.openShadow && node.shadowRoot ? node.shadowRoot : node;
      const btn = searchRoot.querySelector(rule.reject);
      if (btn instanceof HTMLElement && isSafeRefuseTarget(btn, pageUrl)) {
        return { container: visual, refuseButton: btn, source: rule.id };
      }
    }
  }
  return null;
}

function evaluateGenericBoxElement(
  node: HTMLElement,
  hostEl: Element | null,
  pageUrl: string,
  hiddenCandidates?: Set<HTMLElement>,
): { container: HTMLElement; refuseButton: HTMLElement; area: number } | null {
  if (isInsideOwnHost(node, hostEl)) return null;
  const tag = node.tagName;
  if (tag === 'BODY' || tag === 'HTML' || tag === 'MAIN') return null;

  // Filter by CSS position BEFORE reading text or computing rects.
  const isDialog = node.matches(DIALOG_SELECTOR);
  const cs = window.getComputedStyle(node);
  const isFloating = cs.position === 'fixed' || cs.position === 'sticky';
  if (!isDialog && !isFloating) return null;

  if (!isVisibleBannerBox(node, cs)) {
    rememberHiddenCandidate(hiddenCandidates, node);
    return null;
  }

  const rect = node.getBoundingClientRect();
  // Ignore full-page app shells.
  if (rect.height > window.innerHeight * 0.85 && rect.width > window.innerWidth * 0.9 && !isDialog) {
    return null;
  }

  const text = collectTextWithOpenShadows(node);
  if (!isCookieBannerText(text)) return null;
  if (isExcludedPopupText(text)) return null;
  if (isPayOrAcceptText(text)) return null;
  if (hasVisibleFillableField(node)) return null;

  const clickables = collectVisibleClickables(node);
  if (!clickables.length) return null;
  const buttonLabels = clickables.map(getButtonLabel);
  const attributes = getBoxAttributes(node);
  const title = extractFirstHeading(node);

  // Prefer sure refuse labels first, then validated short refuse labels.
  let chosen: HTMLElement | null = null;
  for (let pass = 0; pass < 2 && !chosen; pass += 1) {
    for (let i = 0; i < clickables.length; i += 1) {
      const btn = clickables[i]!;
      const label = buttonLabels[i]!;
      if (pass === 0 ? !isSureRefuseButtonText(label) : !isClearRefuseButtonText(label)) continue;
      if (!isSafeRefuseTarget(btn, pageUrl)) continue;
      if (
        evaluateGenericBanner({
          text,
          title,
          attributes,
          buttonLabels,
          candidateLabel: label,
          hasFillableField: false,
        })
      ) {
        chosen = btn;
        break;
      }
    }
  }
  if (!chosen) return null;

  return { container: node, refuseButton: chosen, area: rect.width * rect.height };
}

function scanSubtreeGeneric(
  scope: Document | ShadowRoot | Element,
  hostEl: Element | null,
  pageUrl: string,
  candidates: { container: HTMLElement; refuseButton: HTMLElement; area: number }[],
  hiddenCandidates: Set<HTMLElement> | undefined,
  depth: number,
  seen: Set<HTMLElement>,
): void {
  if (depth > MAX_SHADOW_DEPTH) return;

  if (scope instanceof HTMLElement && scope.matches(GENERIC_BOX_SELECTOR) && !seen.has(scope)) {
    seen.add(scope);
    const hit = evaluateGenericBoxElement(scope, hostEl, pageUrl, hiddenCandidates);
    if (hit) candidates.push(hit);
  }

  for (const node of scope.querySelectorAll(GENERIC_BOX_SELECTOR)) {
    if (!(node instanceof HTMLElement)) continue;
    if (seen.has(node)) continue;
    seen.add(node);
    const hit = evaluateGenericBoxElement(node, hostEl, pageUrl, hiddenCandidates);
    if (hit) candidates.push(hit);
    if (node.shadowRoot) {
      const cmpHit = scanKnownCmpsInRoot(node.shadowRoot, hostEl, pageUrl, hiddenCandidates);
      if (cmpHit) {
        const rect = cmpHit.container.getBoundingClientRect();
        candidates.push({
          container: cmpHit.container,
          refuseButton: cmpHit.refuseButton,
          area: rect.width * rect.height,
        });
      }
      scanSubtreeGeneric(node.shadowRoot, hostEl, pageUrl, candidates, hiddenCandidates, depth + 1, seen);
    }
  }
}

/**
 * Full top-frame cookie banner scan (initial load or explicit on-demand `alt + c`).
 * Open shadow roots included; iframes ignored. Optionally records hidden
 * fixed/sticky/dialog boxes into `hiddenCandidates` so fade-in checks stay cheap.
 */
export function findCookieBanner(
  hostEl: Element | null = null,
  hiddenCandidates?: Set<HTMLElement>,
): FoundCookieBanner | null {
  const pageUrl = location.href;
  const known = scanKnownCmpsInRoot(document, hostEl, pageUrl, hiddenCandidates);
  if (known) return known;

  const candidates: { container: HTMLElement; refuseButton: HTMLElement; area: number }[] = [];
  const seen = new Set<HTMLElement>();
  scanSubtreeGeneric(document, hostEl, pageUrl, candidates, hiddenCandidates, 0, seen);
  if (!candidates.length) return null;

  candidates.sort((a, b) => a.area - b.area);
  const best = candidates[0]!;
  return { container: best.container, refuseButton: best.refuseButton, source: 'generic' };
}

/**
 * Fast incremental cookie banner scan used by the MutationObserver, fade-in
 * retry timers, and `transitionend`/`animationend`. Never scans the whole DOM.
 */
export function findCookieBannerIncremental(input: IncrementalBannerScanInput): FoundCookieBanner | null {
  const { hostEl, addedNodes, styleChangedNodes, hiddenCandidates } = input;
  const pageUrl = location.href;

  // 1. Direct known CMP check (single selector lookup in C++).
  const known = scanKnownCmpsInRoot(document, hostEl, pageUrl, hiddenCandidates);
  if (known) return known;

  const candidates: { container: HTMLElement; refuseButton: HTMLElement; area: number }[] = [];
  const seen = new Set<HTMLElement>();

  const checkElementOnly = (el: Element | null): void => {
    if (!(el instanceof HTMLElement) || seen.has(el)) return;
    seen.add(el);
    const hit = evaluateGenericBoxElement(el, hostEl, pageUrl, hiddenCandidates);
    if (hit) candidates.push(hit);
  };

  const checkAncestors = (el: Element): void => {
    let cur: Element | null = el;
    while (cur && cur !== document.body && cur !== document.documentElement) {
      checkElementOnly(cur);
      cur = cur.parentElement;
    }
  };

  // 2. Previously seen hidden fixed/sticky/dialog boxes (handles fade-ins via class toggle).
  for (const el of hiddenCandidates) {
    if (!el.isConnected) {
      hiddenCandidates.delete(el);
      continue;
    }
    if (el.matches(COMBINED_CMP_CONTAINER_SELECTOR)) {
      const cmp = scanKnownCmpsInRoot(el.parentElement?.shadowRoot ?? document, hostEl, pageUrl, hiddenCandidates);
      if (cmp) return cmp;
    }
    checkElementOnly(el);
  }

  // 3. Elements that just finished a transition or animation (and their ancestors only).
  for (const el of styleChangedNodes) {
    if (!el.isConnected || isInsideOwnHost(el, hostEl)) continue;
    checkAncestors(el);
  }

  // 4. Newly added elements (their ancestors + their own descendants only, never the whole page).
  for (const el of addedNodes) {
    if (!el.isConnected || isInsideOwnHost(el, hostEl)) continue;
    if (el instanceof HTMLElement) {
      checkAncestors(el);
      if (el.shadowRoot) {
        const cmp = scanKnownCmpsInRoot(el.shadowRoot, hostEl, pageUrl, hiddenCandidates);
        if (cmp) return cmp;
        scanSubtreeGeneric(el.shadowRoot, hostEl, pageUrl, candidates, hiddenCandidates, 1, seen);
      }
      // Only scan inside newly added nodes that actually contain box descendants.
      if (el.childElementCount > 0) {
        scanSubtreeGeneric(el, hostEl, pageUrl, candidates, hiddenCandidates, 0, seen);
      }
    }
  }

  if (!candidates.length) return null;
  candidates.sort((a, b) => a.area - b.area);
  const best = candidates[0]!;
  return { container: best.container, refuseButton: best.refuseButton, source: 'generic' };
}
