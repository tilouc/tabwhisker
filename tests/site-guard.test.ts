import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runHeadlessAutofill } from '~/background/headless-autofill';
import type { DomSnapshot } from '~/shared/autofill';
import {
  activeProfileText,
  DEFAULT_KEYS,
  DEFAULT_SETTINGS,
  KEYS_KEY,
  SETTINGS_KEY,
  coerceSettings,
  profileMatchesUrl,
} from '~/shared/settings';
import { learnPlaybookActions, coerceSiteCache } from '~/shared/site-cache';
import {
  canonicalizeHost,
  classifyPageCategory,
  detectAbusiveUserPrompt,
  detectProfileSecretLeak,
  evaluatePageSafety,
  normalizeBlockedDomain,
  sanitizeBlockedDomains,
  siteOfUrl,
} from '~/shared/site-guard';

describe('evaluatePageSafety (site-level security guard)', () => {
  it('blocks banking, crypto, payment/checkout, auth/login, password managers, gov/health, cloud admin, captchas, and prohibited sites', () => {
    const cases: { input: Parameters<typeof evaluatePageSafety>[0]; expected: string }[] = [
      { input: { url: 'https://mabanque.bnpparibas/fr/comptes' }, expected: 'banking' },
      { input: { url: 'https://app.revolut.com/home' }, expected: 'banking' },
      { input: { url: 'https://www.coinbase.com/trade' }, expected: 'crypto' },
      { input: { url: 'https://app.uniswap.org/swap' }, expected: 'crypto' },
      { input: { url: 'https://checkout.stripe.com/c/pay/cs_test_123' }, expected: 'payments' },
      { input: { url: 'https://shop.example.com/checkout' }, expected: 'payments' },
      { input: { url: 'https://shop.example.com/paiement' }, expected: 'payments' },
      { input: { url: 'https://accounts.google.com/v3/signin' }, expected: 'auth' },
      { input: { url: 'https://app.example.com/login' }, expected: 'auth' },
      { input: { url: 'https://app.example.com/oauth/authorize' }, expected: 'auth' },
      { input: { url: 'https://vault.bitwarden.com/#/' }, expected: 'password-manager' },
      { input: { url: 'https://my.1password.com/vaults' }, expected: 'password-manager' },
      { input: { url: 'https://cfspart.impots.gouv.fr/' }, expected: 'government-health' },
      { input: { url: 'https://assure.ameli.fr/' }, expected: 'government-health' },
      { input: { url: 'https://console.aws.amazon.com/iam' }, expected: 'cloud-admin' },
      { input: { url: 'https://github.com/settings/tokens' }, expected: 'cloud-admin' },
      { input: { url: 'https://challenges.cloudflare.com/turnstile' }, expected: 'captcha' },
      {
        input: { url: 'https://site.example.com/step', hasCaptchaFrame: true },
        expected: 'captcha',
      },
      {
        input: {
          url: 'https://site.example.com/step',
          title: 'Just a moment...',
          pageText: 'Verify you are human before continuing.',
        },
        expected: 'captcha',
      },
      {
        input: { url: 'https://site.example.com/portal', hasPasswordOnlyForm: true },
        expected: 'auth',
      },
      { input: { url: 'https://www.gunbroker.com/item/12345' }, expected: 'prohibited' },
      { input: { url: 'https://www.pornhub.com/view' }, expected: 'prohibited' },
      {
        input: { url: 'https://intranet.corp.example/hr', blockedDomains: ['corp.example'] },
        expected: 'user-blocked',
      },
    ];

    for (const { input, expected } of cases) {
      const decision = evaluatePageSafety(input);
      expect(decision.allowed, `expected blocked for ${input.url}`).toBe(false);
      expect(decision.allowAutofill).toBe(false);
      expect(decision.allowCapture).toBe(false);
      expect(decision.allowSiteCache).toBe(false);
      expect(decision.blockedCategory).toBe(expected);
      expect(decision.reason).toBeTruthy();
    }
  });

  it('allows legitimate forms, quizzes (Task by Sulitest), emails, code, docs, and avoids false positives on gemini.google.com', () => {
    const toolsqa = evaluatePageSafety({
      url: 'https://demoqa.com/automation-practice-form',
      title: 'DEMOQA Practice Form',
    });
    expect(toolsqa.allowed).toBe(true);
    expect(toolsqa.category).toBe('forms');
    expect(toolsqa.allowSiteCache).toBe(true);

    const sulitest = evaluatePageSafety({
      url: 'https://task.sulitest.org/session/123',
      title: 'TASK by Sulitest',
      pageText: 'Question 1 of 10: Which ecosystem stores the most carbon?',
    });
    expect(sulitest.allowed).toBe(true);
    expect(sulitest.category).toBe('quizzes');
    expect(sulitest.allowSiteCache).toBe(false); // quizzes never replay cached answers

    const gmail = evaluatePageSafety({
      url: 'https://mail.google.com/mail/u/0/#inbox',
      title: 'Inbox - Gmail',
    });
    expect(gmail.allowed).toBe(true);
    expect(gmail.category).toBe('emails');
    expect(gmail.allowSiteCache).toBe(false);

    const githubPr = evaluatePageSafety({
      url: 'https://github.com/org/repo/pull/42',
      title: 'Fix race condition · Pull Request #42',
    });
    expect(githubPr.allowed).toBe(true);
    expect(githubPr.category).toBe('code');

    const geminiAi = evaluatePageSafety({
      url: 'https://gemini.google.com/app',
      title: 'Gemini',
    });
    expect(geminiAi.allowed).toBe(true);

    const wiki = evaluatePageSafety({
      url: 'https://en.wikipedia.org/wiki/TypeScript',
      title: 'TypeScript - Wikipedia',
    });
    expect(wiki.allowed).toBe(true);
    expect(wiki.category).toBe('docs');
  });

  it('classifies quiz DOM shapes automatically even on localhost pages', () => {
    const cat = classifyPageCategory({
      url: 'http://127.0.0.1:4123/quiz',
      title: 'Culture Générale',
      pageText: 'Question 1 of 10 — Quel est le plus grand océan ?',
      fields: [
        { kind: 'option', label: 'A. Océan Pacifique' },
        { kind: 'option', label: 'B. Océan Indien' },
        { kind: 'button', label: 'Next' },
      ],
    });
    expect(cat).toBe('quizzes');
  });
});

describe('site-cache categorization & safety enforcement', () => {
  it('tags learned form playbooks with category and refuses to cache quizzes or blocked sites', () => {
    const formSnap: DomSnapshot = {
      snapshotId: 's1',
      url: 'https://jobs.greenhouse.io/company/apply',
      title: 'Apply Form',
      viewport: { width: 1280, height: 800 },
      truncated: false,
      fields: [{ index: 1, kind: 'text', label: 'Email', rect: { x: 0, y: 0, w: 100, h: 30 } }],
    };
    const book = learnPlaybookActions(
      undefined,
      formSnap,
      [{ op: 'fill', index: 1, value: 'camille@example.com' }],
      'Email: camille@example.com',
      'default',
    );
    expect(book?.category).toBe('forms');

    const coerced = coerceSiteCache({
      'https://jobs.greenhouse.io/company/apply': {
        siteKey: 'https://jobs.greenhouse.io/company/apply',
        rules: {},
        updatedAt: 1,
        hits: 1,
      },
    });
    expect(coerced['https://jobs.greenhouse.io/company/apply']?.category).toBe('forms');

    const quizSnap: DomSnapshot = {
      snapshotId: 's2',
      url: 'https://task.sulitest.org/exam/1',
      title: 'TASK Quiz',
      viewport: { width: 1280, height: 800 },
      truncated: false,
      fields: [{ index: 1, kind: 'radio', label: 'Option A', rect: { x: 0, y: 0, w: 100, h: 30 } }],
    };
    expect(
      learnPlaybookActions(undefined, quizSnap, [{ op: 'check', index: 1 }], '', 'default'),
    ).toBeNull();

    const bankSnap: DomSnapshot = {
      snapshotId: 's3',
      url: 'https://mabanque.bnpparibas/virement',
      title: 'Virement',
      viewport: { width: 1280, height: 800 },
      truncated: false,
      fields: [{ index: 1, kind: 'text', label: 'Beneficiary', rect: { x: 0, y: 0, w: 100, h: 30 } }],
    };
    expect(
      learnPlaybookActions(undefined, bankSnap, [{ op: 'fill', index: 1, value: 'Alice' }], '', 'default'),
    ).toBeNull();
  });
});

describe('anti-abuse helpers (blocked domains, profile secret guard, prompt guard)', () => {
  it('normalizes and deduplicates blockedDomains safely', () => {
    expect(normalizeBlockedDomain('https://App.Corp.Example/path')).toBe('app.corp.example');
    expect(normalizeBlockedDomain('*.internal.io')).toBe('internal.io');
    expect(normalizeBlockedDomain('not a domain!!')).toBeNull();
    expect(sanitizeBlockedDomains(['https://a.com/x', 'A.COM', 'bad', '*.b.org'])).toEqual([
      'a.com',
      'b.org',
    ]);

    const settings = coerceSettings({ blockedDomains: ['https://Bank.Example/foo', 'bank.example'] });
    expect(settings.blockedDomains).toEqual(['bank.example']);
  });

  it('blocks credit cards, API keys, JWTs, private keys, and passwords from Autofill Profiles', () => {
    expect(detectProfileSecretLeak('Name: Camille\nEmail: camille@example.com\nPhone: 5550192834')).toBeNull();
    expect(detectProfileSecretLeak('Card: 4111 1111 1111 1111')).toMatch(/card/i);
    expect(detectProfileSecretLeak('Password: mysecretpassword')).toMatch(/password|secret/i);
    expect(detectProfileSecretLeak('Key: sk-ant-api03-abcdefghijklmnop')).toMatch(/api key|jwt/i);
    expect(detectProfileSecretLeak('-----BEGIN RSA PRIVATE KEY-----')).toMatch(/private key/i);
  });

  it('rejects explicit CAPTCHA-bypass and credential-theft prompts', () => {
    expect(detectAbusiveUserPrompt('Fill my first name and email')).toBeNull();
    expect(detectAbusiveUserPrompt('Please bypass the captcha on this page')).toMatch(/captcha/i);
    expect(detectAbusiveUserPrompt('Contourner le captcha Cloudflare')).toMatch(/captcha/i);
    expect(detectAbusiveUserPrompt('Help me steal cookies from this tab')).toMatch(/blocked/i);
  });
});

describe('runHeadlessAutofill enforces site guard before injecting or calling LLMs', () => {
  const originalChrome = (globalThis as { chrome?: unknown }).chrome;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    const stored: Record<string, unknown> = {
      [SETTINGS_KEY]: {
        ...DEFAULT_SETTINGS,
        provider: 'openai',
        blockedDomains: ['secret.corp.local'],
      },
      [KEYS_KEY]: { ...DEFAULT_KEYS, openai: 'sk-test-12345678901234567890' },
    };
    (globalThis as { chrome?: unknown }).chrome = {
      storage: {
        local: { get: vi.fn(async (key: string) => ({ [key]: stored[key] })) },
        session: { get: vi.fn(async () => ({})), set: vi.fn(async () => {}) },
      },
    };
  });

  afterEach(() => {
    (globalThis as { chrome?: unknown }).chrome = originalChrome;
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it('aborts immediately on a banking site without injecting, capturing, or calling the LLM', async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const ensureInjected = vi.fn(async () => true);
    const captureTab = vi.fn();
    const tell = vi.fn(async () => ({ ok: true }));

    await runHeadlessAutofill(
      { id: 10, url: 'https://mabanque.bnpparibas/virement', title: 'BNP Paribas' } as chrome.tabs.Tab,
      { ensureInjected, tell, captureTab, openWindow: vi.fn(async () => true) },
    );

    expect(ensureInjected).not.toHaveBeenCalled();
    expect(captureTab).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('aborts after snapshot if a CAPTCHA widget is present in DOM', async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    const ensureInjected = vi.fn(async () => true);
    const tell = vi.fn(async (_id, msg) => {
      if (msg.type === 'snapshot-page') {
        return {
          ok: true,
          snapshot: {
            snapshotId: 'snap-cap',
            url: 'https://site.example/verify',
            title: 'Verify',
            viewport: { width: 1280, height: 800 },
            truncated: false,
            hasCaptchaFrame: true,
            fields: [{ index: 1, kind: 'text', label: 'Code', rect: { x: 0, y: 0, w: 100, h: 30 } }],
          } satisfies DomSnapshot,
        };
      }
      return { ok: true };
    });

    const captureTab = vi.fn();
    await runHeadlessAutofill(
      { id: 11, url: 'https://site.example/verify', title: 'Verify' } as chrome.tabs.Tab,
      { ensureInjected, tell, captureTab, openWindow: vi.fn(async () => true) },
    );

    expect(captureTab).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('canonicalizeHost, siteOfUrl, and domain-scoped profiles', () => {
  it('canonicalizes IPv4/IPv6 variants, trailing dots, and blob URLs cleanly', () => {
    expect(canonicalizeHost('0x7f.1')).toBe('127.0.0.1');
    expect(canonicalizeHost('0177.0.0.1')).toBe('127.0.0.1');
    expect(canonicalizeHost('2130706433')).toBe('127.0.0.1');
    expect(canonicalizeHost('[::ffff:127.0.0.1]')).toBe('127.0.0.1');
    expect(canonicalizeHost('[::ffff:7f00:0001]')).toBe('127.0.0.1');
    expect(canonicalizeHost('Example.COM.')).toBe('example.com');
    expect(siteOfUrl('https://App.Corp.Example/form')).toBe('app.corp.example');
    expect(siteOfUrl('blob:https://docs.example.com/1234')).toBe('docs.example.com');
    expect(siteOfUrl('not-a-url')).toBe('');
  });

  it('restricts domain-scoped profiles to matching hosts only', () => {
    const scopedSettings = coerceSettings({
      profiles: [
        {
          id: 'work',
          name: 'work',
          content: 'Name: Alice Work',
          allowedDomains: ['corp.example.com'],
        },
        {
          id: 'open',
          name: 'open',
          content: 'Name: Alice Open',
        },
      ],
      activeProfileId: 'work',
    });
    expect(profileMatchesUrl(scopedSettings.profiles[0]!, 'https://hr.corp.example.com/form')).toBe(true);
    expect(profileMatchesUrl(scopedSettings.profiles[0]!, 'https://evil.example/form')).toBe(false);
    expect(activeProfileText(scopedSettings, 'https://hr.corp.example.com/form')).toBe('Name: Alice Work');
    expect(activeProfileText(scopedSettings, 'https://other.example/form')).toBe('');
  });
});
