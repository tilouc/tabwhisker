// Site-level security guard, anti-abuse protection, and automatic page/playbook
// categorization for tabwhisker.
//
// Pure TypeScript with zero DOM or Chrome API dependencies so every rule runs
// identically in the MV3 service worker, content script, floating panel, and vitest.

import type { SnapshotField } from './autofill';

export const PAGE_CATEGORIES = [
  'forms',
  'quizzes',
  'emails',
  'code',
  'docs',
  'other',
] as const;

export type PageCategory = (typeof PAGE_CATEGORIES)[number];

export const PAGE_CATEGORY_LABELS: Record<PageCategory, string> = {
  forms: 'forms',
  quizzes: 'quizzes',
  emails: 'emails',
  code: 'code',
  docs: 'docs',
  other: 'other',
};

export type BlockedCategory =
  | 'banking'
  | 'crypto'
  | 'payments'
  | 'auth'
  | 'password-manager'
  | 'government-health'
  | 'cloud-admin'
  | 'captcha'
  | 'prohibited'
  | 'user-blocked';

export const BLOCKED_CATEGORY_LABELS: Record<BlockedCategory, string> = {
  banking: 'banking',
  crypto: 'crypto',
  payments: 'payments',
  auth: 'auth / login',
  'password-manager': 'password vault',
  'government-health': 'gov / health',
  'cloud-admin': 'cloud admin',
  captcha: 'captcha',
  prohibited: 'prohibited',
  'user-blocked': 'blocked site',
};

export interface PageGuardInput {
  url?: string;
  title?: string;
  pageText?: string;
  fields?: readonly Pick<SnapshotField, 'kind' | 'label' | 'section'>[];
  hasCaptchaFrame?: boolean;
  hasPasswordOnlyForm?: boolean;
  blockedDomains?: readonly string[];
}

export interface PageGuardDecision {
  allowed: boolean;
  /** whether autofill / DOM interaction is permitted on this page. */
  allowAutofill: boolean;
  /** whether screenshot capture / LLM solving is permitted on this page. */
  allowCapture: boolean;
  /** whether this page may be learned or replayed in local site-cache playbooks. */
  allowSiteCache: boolean;
  /** classified page category used for UI badges, prompt context, and site-cache filters. */
  category: PageCategory;
  /** populated when the page is blocked. */
  blockedCategory?: BlockedCategory;
  /** concise user-facing reason when blocked. */
  reason?: string;
}

export const MAX_BLOCKED_DOMAINS = 100;

export function isPageCategory(value: unknown): value is PageCategory {
  return typeof value === 'string' && (PAGE_CATEGORIES as readonly string[]).includes(value);
}

/**
 * Normalizes a user-supplied domain or URL into a clean lowercase hostname
 * (e.g. "https://App.Bank.com/foo" -> "app.bank.com"), or null if invalid.
 */
export function normalizeBlockedDomain(raw: string): string | null {
  const trimmed = String(raw || '').trim().toLowerCase();
  if (!trimmed || trimmed.length > 253) return null;
  const candidate = trimmed.replace(/^\*\./, '');
  let host = '';
  try {
    const parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate) ? candidate : `https://${candidate}`);
    host = parsed.hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return null;
  }
  if (!host || /\s/.test(host) || !/^[a-z0-9.-]+$/.test(host)) return null;
  if (!host.includes('.') && host !== 'localhost') return null;
  return host;
}

function parseIpv4Part(part: string): number | null {
  if (!part) return null;
  if (/^0x[0-9a-f]+$/i.test(part)) return Number.parseInt(part.slice(2), 16);
  if (/^0[0-7]+$/.test(part) && part.length > 1) return Number.parseInt(part.slice(1), 8);
  if (/^\d+$/.test(part)) return Number.parseInt(part, 10);
  return null;
}

function tryCanonicalizeIpv4(host: string): string | null {
  const parts = host.split('.');
  if (parts.length < 1 || parts.length > 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    const val = parseIpv4Part(part);
    if (val === null || !Number.isFinite(val) || val < 0) return null;
    nums.push(val);
  }
  let addr: number;
  if (nums.length === 1) {
    if (nums[0]! > 0xffffffff) return null;
    addr = nums[0]!;
  } else if (nums.length === 2) {
    if (nums[0]! > 255 || nums[1]! > 0xffffff) return null;
    addr = (nums[0]! << 24) | nums[1]!;
  } else if (nums.length === 3) {
    if (nums[0]! > 255 || nums[1]! > 255 || nums[2]! > 0xffff) return null;
    addr = (nums[0]! << 24) | (nums[1]! << 16) | nums[2]!;
  } else {
    if (nums.some((n) => n > 255)) return null;
    addr = (nums[0]! << 24) | (nums[1]! << 16) | (nums[2]! << 8) | nums[3]!;
  }
  const u = addr >>> 0;
  return `${(u >>> 24) & 255}.${(u >>> 16) & 255}.${(u >>> 8) & 255}.${u & 255}`;
}

/**
 * Canonicalizes a hostname into browser-equivalent form: unwraps `[...]`, strips
 * trailing dots, normalizes IDNA punycode, resolves hex/octal/integer IPv4 and
 * `::ffff:` IPv6-mapped IPv4 literals.
 */
export function canonicalizeHost(rawHost: string): string {
  let h = (rawHost ?? '').trim();
  if (!h) return '';
  try {
    h = decodeURIComponent(h);
  } catch {
    // keep original if malformed percent escape
  }
  h = h.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '');
  if (!h) return '';

  // Unwrap IPv6-mapped IPv4 (`::ffff:127.0.0.1` or `::ffff:7f00:1`).
  if (h.startsWith('::ffff:')) {
    const tail = h.slice(7);
    const v4 = tryCanonicalizeIpv4(tail);
    if (v4) return v4;
    const hexPair = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(tail);
    if (hexPair) {
      const hi = Number.parseInt(hexPair[1]!, 16);
      const lo = Number.parseInt(hexPair[2]!, 16);
      return `${(hi >>> 8) & 255}.${hi & 255}.${(lo >>> 8) & 255}.${lo & 255}`;
    }
  }

  const ipv4 = tryCanonicalizeIpv4(h);
  if (ipv4) return ipv4;

  // Let WHATWG URL normalize full-width Unicode / IDNA domains into punycode.
  if (!h.includes(':') && /[^\x20-\x7e]/.test(h)) {
    try {
      const normalized = new URL(`https://${h}`).hostname.toLowerCase().replace(/\.+$/, '');
      if (normalized) return normalized;
    } catch {
      // fall through
    }
  }
  return h;
}

// eslint-disable-next-line no-control-regex
const URL_PREPROCESS_STRIP_RE = /[\u0000-\u001f\u007f]+/g;

function preprocessRawUrl(rawUrl: string): string {
  const cleaned = (rawUrl ?? '').trim().replace(URL_PREPROCESS_STRIP_RE, '');
  if (!cleaned) return '';
  const schemePrefix = /^([a-z][a-z0-9+.-]*):/i.exec(cleaned)?.[1]?.toLowerCase();
  if (schemePrefix === 'http' || schemePrefix === 'https') {
    return cleaned.replace(/\\/g, '/');
  }
  return cleaned;
}

export function siteOfUrl(rawUrl: string | undefined): string {
  const cleaned = preprocessRawUrl(rawUrl ?? '');
  if (!cleaned) return '';
  try {
    const unwrapped = cleaned.toLowerCase().startsWith('blob:') ? cleaned.slice(5) : cleaned;
    const parsed = new URL(unwrapped);
    return canonicalizeHost(parsed.hostname);
  } catch {
    return '';
  }
}

export function sanitizeBlockedDomains(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') continue;
    const norm = normalizeBlockedDomain(entry);
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
    if (out.length >= MAX_BLOCKED_DOMAINS) break;
  }
  return out;
}

function hostMatchesList(host: string, domains: readonly string[]): boolean {
  if (!host) return false;
  for (const domain of domains) {
    if (host === domain || host.endsWith(`.${domain}`)) return true;
  }
  return false;
}

function parsePageUrl(rawUrl?: string): { protocol: string; host: string; pathname: string; full: string } | null {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    return {
      protocol: parsed.protocol.toLowerCase(),
      host: parsed.hostname.toLowerCase().replace(/\.+$/, ''),
      pathname: parsed.pathname.toLowerCase(),
      full: parsed.href.toLowerCase(),
    };
  } catch {
    return null;
  }
}

// --- Built-in non-bypassable sensitive & prohibited domain lists ---

const BANKING_DOMAINS = [
  'bnpparibas',
  'mabanque.bnpparibas',
  'societegenerale.fr',
  'particuliers.sg.fr',
  'credit-agricole.fr',
  'boursobank.com',
  'boursorama.com',
  'labanquepostale.fr',
  'caisse-epargne.fr',
  'lcl.fr',
  'cic.fr',
  'creditmutuel.fr',
  'banquepopulaire.fr',
  'hellobank.fr',
  'fortuneo.fr',
  'monabanq.com',
  'revolut.com',
  'n26.com',
  'wise.com',
  'qonto.com',
  'shine.fr',
  'lydia-app.com',
  'sumeria.eu',
  'chase.com',
  'bankofamerica.com',
  'wellsfargo.com',
  'citibank.com',
  'citi.com',
  'capitalone.com',
  'usbank.com',
  'pnc.com',
  'hsbc.com',
  'hsbc.fr',
  'hsbc.co.uk',
  'barclays.co.uk',
  'lloydsbank.co.uk',
  'natwest.com',
  'monzo.com',
  'starlingbank.com',
  'ing.com',
  'ing.fr',
  'santander.com',
  'santander.co.uk',
  'deutsche-bank.de',
  'commerzbank.de',
  'ubs.com',
  'americanexpress.com',
  'discover.com',
  'schwab.com',
  'fidelity.com',
  'vanguard.com',
  'interactivebrokers.com',
  'degiro.fr',
  'degiro.eu',
  'traderepublic.com',
  'robinhood.com',
];

const PAYMENT_DOMAINS = [
  'paypal.com',
  'venmo.com',
  'checkout.stripe.com',
  'dashboard.stripe.com',
  'billing.stripe.com',
  'pay.google.com',
  'pay.amazon.com',
  'pay.shopify.com',
  'adyen.com',
  'checkout.com',
  'klarna.com',
  'mollie.com',
  'paylib.fr',
];

const CRYPTO_DOMAINS = [
  'coinbase.com',
  'binance.com',
  'binance.us',
  'kraken.com',
  'okx.com',
  'bybit.com',
  'kucoin.com',
  'bitstamp.net',
  'crypto.com',
  'gemini.com', // exact domain only — never matches gemini.google.com
  'ledger.com',
  'trezor.io',
  'metamask.io',
  'phantom.app',
  'rabby.io',
  'rainbow.me',
  'uniswap.org',
  'aave.com',
  'opensea.io',
  'blockchain.com',
];

const PASSWORD_MANAGER_DOMAINS = [
  '1password.com',
  'bitwarden.com',
  'dashlane.com',
  'lastpass.com',
  'keepersecurity.com',
  'nordpass.com',
  'enpass.io',
  'pass.proton.me',
];

const IDENTITY_SSO_DOMAINS = [
  'accounts.google.com',
  'myaccount.google.com',
  'login.microsoftonline.com',
  'login.live.com',
  'appleid.apple.com',
  'id.apple.com',
  'franceconnect.gouv.fr',
  'login.gov',
];

const GOV_HEALTH_DOMAINS = [
  'impots.gouv.fr',
  'ameli.fr',
  'caf.fr',
  'ants.gouv.fr',
  'monespacesante.fr',
  'irs.gov',
  'ssa.gov',
  'hmrc.gov.uk',
];

const CLOUD_ADMIN_DOMAINS = [
  'console.aws.amazon.com',
  'signin.aws.amazon.com',
  'console.cloud.google.com',
  'portal.azure.com',
  'dash.cloudflare.com',
];

const PROHIBITED_DOMAINS = [
  'gunbroker.com',
  'armslist.com',
  'budsgunshop.com',
  'palmettostatearmory.com',
  'brownells.com',
  'cheaperthandirt.com',
  'naturabuy.fr',
  'pornhub.com',
  'xvideos.com',
  'xnxx.com',
  'onlyfans.com',
  'chaturbate.com',
  'xhamster.com',
  'redtube.com',
  'youporn.com',
];

const CAPTCHA_DOMAINS = [
  'challenges.cloudflare.com',
  'hcaptcha.com',
  'arkoselabs.com',
  'funcaptcha.com',
  'geetest.com',
  'captcha-delivery.com',
];

const PAYMENT_PATH_RE =
  /(?:^|\/)(?:checkout|payment|payments|pay\/|billing\/(?:payment|card|method)|card[-_]?details|paiement|commande\/paiement|wire[-_]?transfer|bank[-_]?transfer|virement|send[-_]?money)(?:\/|$|\?)/i;

const AUTH_PATH_RE =
  /(?:^|\/)(?:log[-_]?in|sign[-_]?in|signin|oauth2?\/(?:authorize|auth|consent)|sso\/|2fa|mfa|two[-_]?factor|otp[-_]?verify|verify[-_]?identity|reset[-_]?password|forgot[-_]?password|change[-_]?password|connexion|se[-_]?connecter)(?:\/|$|\?)/i;

const CAPTCHA_TEXT_RE =
  /(?:verify\s+you\s+are\s+(?:a\s+)?human|are\s+you\s+a\s+robot|i['’]m\s+not\s+a\s+robot|cloudflare\s+turnstile|checking\s+(?:if\s+the\s+site\s+connection\s+is\s+secure|your\s+browser\s+before\s+accessing)|just\s+a\s+moment\.{0,3}\s*(?:enable\s+javascript|verify|security)|complete\s+the\s+(?:captcha|security\s+check)|press\s*&\s*hold\s+to\s+confirm\s+you\s+are\s+a\s+human|v[eé]rifiez\s+que\s+vous\s+[eê]tes\s+(?:un\s+)?humain|je\s+ne\s+suis\s+pas\s+un\s+robot)/i;

const SEED_WALLET_TEXT_RE =
  /(?:enter\s+your\s+(?:12|24)[- ]?word\s+(?:secret\s+)?(?:recovery|seed)\s+phrase|import\s+(?:secret\s+)?(?:recovery|seed)\s+phrase|confirm\s+your\s+secret\s+recovery\s+phrase|private\s+key\s+import)/i;

// --- Automatic Page Category Classifiers ---

const EMAIL_HOSTS = [
  'mail.google.com',
  'outlook.live.com',
  'outlook.office.com',
  'outlook.office365.com',
  'mail.proton.me',
  'mail.yahoo.com',
  'app.fastmail.com',
  'app.slack.com',
  'discord.com',
  'teams.microsoft.com',
];

const CODE_HOSTS = [
  'github.com',
  'gitlab.com',
  'bitbucket.org',
  'leetcode.com',
  'hackerrank.com',
  'codewars.com',
  'codesignal.com',
  'codesandbox.io',
  'stackblitz.com',
  'stackoverflow.com',
  'replit.com',
  'codepen.io',
  'jsfiddle.net',
  'exercism.org',
];

const QUIZ_HOSTS = [
  'sulitest.org',
  'quizlet.com',
  'kahoot.it',
  'kahoot.com',
  'moodle.org',
  'instructure.com',
  'blackboard.com',
  'duolingo.com',
  'coursera.org',
  'edx.org',
  'khanacademy.org',
  'udemy.com',
  'wooclap.com',
  'menti.com',
  'slido.com',
  'socrative.com',
];

const FORM_HOSTS = [
  'typeform.com',
  'jotform.com',
  'tally.so',
  'airtable.com',
  'surveymonkey.com',
  'greenhouse.io',
  'lever.co',
  'myworkdayjobs.com',
  'ashbyhq.com',
  'smartrecruiters.com',
  'demoqa.com',
];

const DOCS_HOSTS = [
  'docs.google.com',
  'notion.so',
  'notion.site',
  'wikipedia.org',
  'developer.mozilla.org',
  'arxiv.org',
  'readthedocs.io',
  'confluence.atlassian.com',
  'substack.com',
  'medium.com',
];

const QUIZ_SIGNAL_RE =
  /\b(?:question\s+\d+\s*(?:of|\/|sur)\s*\d+|qcm|quiz|multiple[- ]choice|choose\s+(?:the\s+)?(?:best|correct)\s+answer|select\s+(?:the\s+)?correct|bonne\s+r[eé]ponse|culture\s+g[eé]n[eé]rale|sulitest|score\s*:\s*\d|exam(?:en)?\s+question)\b/i;

const FORM_SIGNAL_RE =
  /\b(?:registration\s+form|application\s+form|contact\s+form|practice\s+form|apply\s+for|submit\s+application|formulaire|inscription|candidature|first\s+name|last\s+name)\b/i;

const EMAIL_SIGNAL_RE = /\b(?:compose|new\s+message|reply\s+all|inbox|nouveau\s+message|bo[iî]te\s+de\s+r[eé]ception|objet|subject\s*:)\b/i;

/**
 * Classifies an allowed web page into one of tabwhisker's 6 workspace categories:
 * `forms` | `quizzes` | `emails` | `code` | `docs` | `other`.
 */
export function classifyPageCategory(input: PageGuardInput): PageCategory {
  const parsed = parsePageUrl(input.url);
  const host = parsed?.host ?? '';
  const path = parsed?.pathname ?? '';
  const title = (input.title ?? '').trim();
  const excerpt = `${title} ${(input.pageText ?? '').slice(0, 1600)}`;
  const fields = input.fields ?? [];

  // 1. High-precision host/path signals
  if (hostMatchesList(host, EMAIL_HOSTS) || (host.endsWith('linkedin.com') && path.startsWith('/messaging'))) {
    return 'emails';
  }
  if (hostMatchesList(host, CODE_HOSTS) || fields.some((f) => f.kind === 'code-editor')) {
    return 'code';
  }
  if (host === 'docs.google.com' && path.startsWith('/forms/')) {
    return QUIZ_SIGNAL_RE.test(excerpt) ? 'quizzes' : 'forms';
  }
  if (hostMatchesList(host, QUIZ_HOSTS) || /\/(?:quiz|exam|test|assessment|qcm)(?:\/|$|\?|-)/i.test(path)) {
    return 'quizzes';
  }
  if (hostMatchesList(host, FORM_HOSTS) || /\/(?:apply|application|register|registration|survey|form|contact)(?:\/|$|\?|-)/i.test(path)) {
    return 'forms';
  }
  if (hostMatchesList(host, DOCS_HOSTS) || /\/(?:docs?|wiki|guide|manual|reference|paper|article)(?:\/|$)/i.test(path)) {
    return 'docs';
  }

  // 2. Semantic DOM & field-shape signals
  if (QUIZ_SIGNAL_RE.test(excerpt)) return 'quizzes';

  const choiceCount = fields.filter((f) => f.kind === 'radio' || f.kind === 'option').length;
  const textInputCount = fields.filter(
    (f) => f.kind === 'text' || f.kind === 'textarea' || f.kind === 'select' || f.kind === 'combobox' || f.kind === 'date',
  ).length;
  const hasNextBtn = fields.some(
    (f) => f.kind === 'button' && /\b(?:next|suivant|check|valider|continue)\b/i.test(f.label),
  );

  if (choiceCount >= 2 && textInputCount === 0 && hasNextBtn) {
    return 'quizzes';
  }
  if (EMAIL_SIGNAL_RE.test(title) && fields.some((f) => f.kind === 'contenteditable' || f.kind === 'textarea')) {
    return 'emails';
  }
  if (textInputCount >= 2 || (textInputCount >= 1 && FORM_SIGNAL_RE.test(excerpt))) {
    return 'forms';
  }
  if (fields.length === 0 && (input.pageText?.length ?? 0) >= 200) {
    return 'docs';
  }

  return 'other';
}

function blockedDecision(
  blockedCategory: BlockedCategory,
  reason: string,
  category: PageCategory = 'other',
): PageGuardDecision {
  return {
    allowed: false,
    allowAutofill: false,
    allowCapture: false,
    allowSiteCache: false,
    category,
    blockedCategory,
    reason,
  };
}

/**
 * Evaluates whether tabwhisker may read, capture, autofill, or cache a page,
 * and returns its classified category.
 */
export function evaluatePageSafety(input: PageGuardInput): PageGuardDecision {
  const parsed = parsePageUrl(input.url);
  const host = parsed?.host ?? '';
  const path = parsed?.pathname ?? '';
  const title = (input.title ?? '').trim();
  const textHead = `${title}\n${(input.pageText ?? '').slice(0, 3000)}`;

  // 1. Restricted browser / non-http(s) URLs
  if (parsed && parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return blockedDecision('prohibited', 'cannot run on restricted browser pages.');
  }
  if (host === 'chromewebstore.google.com' || (host === 'chrome.google.com' && path.startsWith('/webstore'))) {
    return blockedDecision('prohibited', 'cannot run on the chrome web store.');
  }

  // 2. User-configured blocked domains
  const userBlocked = sanitizeBlockedDomains(input.blockedDomains);
  if (host && hostMatchesList(host, userBlocked)) {
    return blockedDecision(
      'user-blocked',
      `blocked by your settings (${host}) — remove it in settings to re-enable.`,
    );
  }

  // 3. CAPTCHA / anti-bot / human-verification challenges (NEVER automate or bypass)
  const hasCaptchaPath =
    (host === 'www.google.com' || host === 'google.com') && path.startsWith('/recaptcha');
  if (
    input.hasCaptchaFrame ||
    hasCaptchaPath ||
    hostMatchesList(host, CAPTCHA_DOMAINS) ||
    CAPTCHA_TEXT_RE.test(textHead)
  ) {
    return blockedDecision(
      'captcha',
      'captcha / anti-bot gate detected — tabwhisker never solves or bypasses human verification.',
    );
  }

  // 4. Built-in high-risk & prohibited domains
  if (hostMatchesList(host, BANKING_DOMAINS)) {
    return blockedDecision(
      'banking',
      'protected banking site — tabwhisker never reads or autofills banking pages.',
    );
  }
  if (hostMatchesList(host, CRYPTO_DOMAINS)) {
    return blockedDecision(
      'crypto',
      'protected crypto wallet / exchange — tabwhisker never operates on crypto sites.',
    );
  }
  if (hostMatchesList(host, PASSWORD_MANAGER_DOMAINS)) {
    return blockedDecision(
      'password-manager',
      'protected password manager — tabwhisker never reads or fills credential vaults.',
    );
  }
  if (hostMatchesList(host, PAYMENT_DOMAINS) || PAYMENT_PATH_RE.test(path)) {
    return blockedDecision(
      'payments',
      'protected payment / checkout page — tabwhisker never autofills payments.',
    );
  }
  if (hostMatchesList(host, IDENTITY_SSO_DOMAINS) || AUTH_PATH_RE.test(path)) {
    return blockedDecision(
      'auth',
      'protected login / auth page — tabwhisker never autofills credentials or 2fa.',
    );
  }
  if (hostMatchesList(host, GOV_HEALTH_DOMAINS)) {
    return blockedDecision(
      'government-health',
      'protected government / health portal — tabwhisker is disabled on sensitive portals.',
    );
  }
  if (
    hostMatchesList(host, CLOUD_ADMIN_DOMAINS) ||
    (host === 'supabase.com' && path.startsWith('/dashboard')) ||
    (host === 'github.com' && /^\/settings\/(?:tokens|keys|security)/.test(path)) ||
    (host === 'vercel.com' && /^\/account\/tokens/.test(path))
  ) {
    return blockedDecision(
      'cloud-admin',
      'protected cloud / token admin console — tabwhisker is disabled here for security.',
    );
  }
  if (hostMatchesList(host, PROHIBITED_DOMAINS) || /(?:^|\.)armurerie[^.]*\.[a-z]{2,}$/i.test(host)) {
    return blockedDecision(
      'prohibited',
      'restricted website — tabwhisker does not run on prohibited or adult/weapon sites.',
    );
  }

  // 5. DOM-level password-only login forms or crypto seed-phrase import screens
  if (input.hasPasswordOnlyForm) {
    return blockedDecision(
      'auth',
      'login / password form detected — tabwhisker never fills passwords or otp codes.',
    );
  }
  if (SEED_WALLET_TEXT_RE.test(textHead) && (input.fields?.length ?? 0) === 0) {
    return blockedDecision(
      'crypto',
      'wallet recovery phrase screen detected — tabwhisker never reads or fills seed phrases.',
    );
  }

  // 6. Allowed page -> classify into workspace category and determine site-cache eligibility
  const category = classifyPageCategory(input);
  // Quizzes & one-off emails must NEVER replay cached static answers across different questions/messages.
  const allowSiteCache = category !== 'quizzes' && category !== 'emails';

  return {
    allowed: true,
    allowAutofill: true,
    allowCapture: true,
    allowSiteCache,
    category,
  };
}

// --- Anti-abuse guard for user prompts & Autofill Profile secret leak guard ---

const ABUSIVE_PROMPT_RE =
  /\b(?:bypass\s+(?:the\s+)?(?:captcha|recaptcha|hcaptcha|turnstile|cloudflare|2fa|mfa|paywall|auth)|solve\s+(?:this\s+|the\s+)?(?:captcha|recaptcha|hcaptcha|turnstile)|crack\s+(?:this\s+|the\s+)?password|brute[- ]?force|steal\s+(?:cookies|passwords|tokens|credentials)|contourner\s+(?:le\s+)?(?:captcha|cloudflare|2fa)|r[eé]soudre\s+(?:le\s+|ce\s+)?captcha|voler\s+(?:les?\s+)?(?:mots?\s+de\s+passe|cookies|tokens))\b/i;

/**
 * Rejects explicit user prompts asking tabwhisker to bypass CAPTCHAs,
 * crack credentials, or steal tokens.
 */
export function detectAbusiveUserPrompt(rawPrompt: string): string | null {
  const text = (rawPrompt ?? '').trim();
  if (!text) return null;
  if (ABUSIVE_PROMPT_RE.test(text)) {
    return 'blocked — tabwhisker cannot solve or bypass captchas, security gates, or steal credentials.';
  }
  return null;
}

const PROFILE_SECRET_LINE_RE =
  /(?:-----BEGIN\s+[A-Z ]*PRIVATE KEY-----|^\s*(?:password|passwd|mot\s*de\s*passe|cvv|cvc|pin|iban|ssn|seed\s*phrase|recovery\s*phrase|private\s*key|secret\s*key|api\s*key)\s*[:=]\s*\S+)/im;

const PROFILE_TOKEN_RE =
  /(?:\bsk-ant-[A-Za-z0-9_-]{8,}|\bsk-[A-Za-z0-9_-]{12,}|\bAIza[0-9A-Za-z_-]{16,}|\bgh[pousr]_[A-Za-z0-9_]{16,}|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{8,})/i;

function passesLuhnCheck(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

/**
 * Checks whether an autofill profile contains secrets that must never be
 * saved into local LLM profile memory (passwords, cards, API keys, private keys).
 */
export function detectProfileSecretLeak(profileText: string): string | null {
  const text = (profileText ?? '').trim();
  if (!text) return null;
  if (PROFILE_SECRET_LINE_RE.test(text)) {
    return 'do not store passwords, card security codes, private keys, or seed phrases in your autofill profile.';
  }
  if (PROFILE_TOKEN_RE.test(text)) {
    return 'api keys or jwt tokens must not be stored in your autofill profile.';
  }
  const cardCandidates = text.match(/\b(?:\d[\s-]?){13,19}\b/g) ?? [];
  for (const cand of cardCandidates) {
    const digits = cand.replace(/[\s-]/g, '');
    if (digits.length >= 13 && digits.length <= 19 && passesLuhnCheck(digits)) {
      return 'payment card numbers must not be stored in your autofill profile.';
    }
  }
  return null;
}
