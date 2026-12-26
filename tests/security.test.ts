import { describe, expect, it } from 'vitest';
import { linkHost, safeMarkdownHref, textNamesHost, toCsv } from '~/app/components/markdown';
import { isLocalBaseUrl, normalizeBaseUrl } from '~/llm/models';
import { createSseParser, describeHttpError, redactSecrets } from '~/llm/sse';
import { isSensitiveField, type DomSnapshot } from '~/shared/autofill';
import {
  FRAME_CHANNEL,
  isFrameMessage,
  isHostMessage,
  isValidCdpInputRequest,
  isValidCircleRect,
  isValidMountNonce,
  isValidShortcutAction,
} from '~/shared/protocol';
import { coerceSettings, DEFAULT_SETTINGS } from '~/shared/settings';
import {
  buildCachedPlan,
  coerceSiteCache,
  learnPlaybookActions,
  looksLikeSensitiveValue,
} from '~/shared/site-cache';

describe('security: endpoint SSRF & TLS enforcement', () => {
  it('blocks cleartext http:// for remote hosts, credentials-in-URL, 0.0.0.0, and cloud metadata IPs', () => {
    expect(normalizeBaseUrl('http://evil.example.com/v1')).toBe('');
    expect(normalizeBaseUrl('http://api.openai.com/v1')).toBe('');
    expect(normalizeBaseUrl('https://user:pass@openrouter.ai/api/v1')).toBe('');
    expect(normalizeBaseUrl('http://0.0.0.0:11434/v1')).toBe('');
    expect(normalizeBaseUrl('http://169.254.169.254/latest/meta-data')).toBe('');
    expect(normalizeBaseUrl('https://169.254.169.254/v1')).toBe('');
    expect(normalizeBaseUrl('http://metadata.google.internal/computeMetadata/v1')).toBe('');
    expect(normalizeBaseUrl('http://[fe80::1]:8080/v1')).toBe('');
    expect(isLocalBaseUrl('http://0.0.0.0:11434/v1')).toBe(false);
    expect(isLocalBaseUrl('http://169.254.169.254/v1')).toBe(false);
  });

  it('permits HTTPS remote endpoints and HTTP loopback/.local servers', () => {
    expect(normalizeBaseUrl('https://openrouter.ai/api/v1/')).toBe('https://openrouter.ai/api/v1');
    expect(normalizeBaseUrl('http://localhost:11434/v1/')).toBe('http://localhost:11434/v1');
    expect(normalizeBaseUrl('http://127.0.0.1:1234/v1')).toBe('http://127.0.0.1:1234/v1');
    expect(normalizeBaseUrl('http://[::1]:8080/v1')).toBe('http://[::1]:8080/v1');
    expect(normalizeBaseUrl('http://ollama.local:11434/v1')).toBe('http://ollama.local:11434/v1');
  });
});

describe('security: secret redaction & SSE buffer DoS protection', () => {
  it('redacts API keys, Bearer tokens, and caller-provided secrets from error strings', () => {
    const customSecret = 'my-custom-gateway-token-987654';
    expect(
      redactSecrets(
        `401: invalid Bearer supersecretbearer12345 and sk-ant-api03-abcdef1234567890 and ${customSecret}`,
        [customSecret],
      ),
    ).toBe('401: invalid Bearer [redacted] and [redacted] and [redacted]');

    expect(
      describeHttpError(401, '{"error":{"message":"bad key AIzaSyD1234567890abcdef123456"}}', []),
    ).toBe('401: bad key [redacted]');
  });

  it('caps undelimited SSE stream buffers to prevent memory exhaustion', () => {
    const parser = createSseParser(128);
    expect(() => parser.push('data: ' + 'x'.repeat(200))).toThrow(/maximum event buffer/i);
  });
});

describe('security: markdown link sanitization', () => {
  it('allows only http, https, and mailto links and rejects dangerous protocols', () => {
    expect(safeMarkdownHref('https://example.com/docs')).toBe('https://example.com/docs');
    expect(safeMarkdownHref('http://localhost:3000')).toBe('http://localhost:3000/');
    expect(safeMarkdownHref('mailto:test@example.com')).toBe('mailto:test@example.com');
    expect(safeMarkdownHref('javascript:alert(1)')).toBeNull();
    expect(safeMarkdownHref('JAVASCRIPT:alert(document.cookie)')).toBeNull();
    expect(safeMarkdownHref('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(safeMarkdownHref('chrome://settings')).toBeNull();
    expect(safeMarkdownHref('chrome-extension://abcdef/panel.html')).toBeNull();
    expect(safeMarkdownHref('file:///etc/passwd')).toBeNull();
    expect(safeMarkdownHref('/relative-path')).toBeNull();
  });

  it('hardens remote host matching and CSV formula-injection escaping', () => {
    expect(linkHost('https://evil.example/login')).toBe('evil.example');
    expect(textNamesHost('paypal.com', 'evil.example')).toBe(false);
    expect(textNamesHost('github.com/nanobrowser', 'www.github.com')).toBe(true);

    const csv = toCsv([
      ['Name', 'Price', 'Formula'],
      ['Shoes, Black', '-12.5', '=HYPERLINK("https://evil.example")'],
    ]);
    expect(csv).toContain('"Shoes, Black"');
    expect(csv).toContain(',-12.5,');
    expect(csv).toContain(`"'=HYPERLINK(""https://evil.example"")"`);
  });
});

describe('security: protocol message & settings coercion validation', () => {
  it('validates postMessage payloads strictly against NaN/malformed fields', () => {
    expect(isFrameMessage({ channel: FRAME_CHANNEL, type: 'ready' })).toBe(true);
    expect(isFrameMessage({ channel: FRAME_CHANNEL, type: 'gesture-start', mode: 'move' })).toBe(true);
    expect(isFrameMessage({ channel: FRAME_CHANNEL, type: 'gesture-start', mode: 'evil' })).toBe(false);
    expect(isFrameMessage({ channel: FRAME_CHANNEL, type: 'gesture-move', dx: NaN, dy: 5 })).toBe(false);
    expect(isFrameMessage({ channel: FRAME_CHANNEL, type: 'set-opacity', opacity: Infinity })).toBe(false);
    expect(isFrameMessage({ channel: FRAME_CHANNEL, type: 'unknown' })).toBe(false);

    expect(
      isHostMessage({
        channel: FRAME_CHANNEL,
        type: 'geometry',
        geometry: { x: 10, y: 10, width: 420, height: 560, opacity: 0.9 },
        mountNonce: '0123456789abcdef0123456789abcdef',
      }),
    ).toBe(true);
    expect(
      isHostMessage({
        channel: FRAME_CHANNEL,
        type: 'geometry',
        geometry: { x: 10, y: 10, width: 420, height: 560, opacity: NaN },
      }),
    ).toBe(false);
  });

  it('validates mount nonces, shortcut actions, circle rects, and CDP requests', () => {
    expect(isValidMountNonce('0123456789abcdef0123456789abcdef')).toBe(true);
    expect(isValidMountNonce('short')).toBe(false);
    expect(isValidMountNonce('ZZZZ56789abcdef0123456789abcdef0')).toBe(false);

    expect(isValidShortcutAction('autofillPage')).toBe(true);
    expect(isValidShortcutAction('__proto__')).toBe(false);

    expect(isValidCdpInputRequest({ op: 'click', x: 120, y: 80 })).toBe(true);
    expect(isValidCdpInputRequest({ op: 'fill', x: -5, y: 80, value: 'hi' })).toBe(false);
    expect(isValidCdpInputRequest({ op: 'fill', x: 5, y: 80, value: 'x'.repeat(2500) })).toBe(false);
    expect(isValidCdpInputRequest({ op: 'eval' as never, x: 5, y: 80 })).toBe(false);

    expect(
      isValidCircleRect({ x: 10, y: 10, width: 50, height: 50, viewportWidth: 1280, viewportHeight: 800 }),
    ).toBe(true);
    expect(
      isValidCircleRect({ x: 10, y: 10, width: 0, height: 50, viewportWidth: 1280, viewportHeight: 800 }),
    ).toBe(false);
  });

  it('sanitizes CSS accent hex values during settings coercion', () => {
    const poisoned = coerceSettings({
      accent: 'red; background-image: url(https://evil.example/leak)',
    });
    expect(poisoned.accent).toBe(DEFAULT_SETTINGS.accent);
    expect(coerceSettings({ accent: '#3b82f6' }).accent).toBe('#3b82f6');
  });
});

describe('security: expanded sensitive field, destructive button & site-cache guards', () => {
  it('blocks crypto keys, API tokens, French financial/health fields, and sensitive sections', () => {
    expect(isSensitiveField({ tagName: 'textarea', label: 'Recovery phrase (12 words)' })).toBe(true);
    expect(isSensitiveField({ tagName: 'input', inputType: 'text', label: 'Mnemonic seed phrase' })).toBe(true);
    expect(isSensitiveField({ tagName: 'input', inputType: 'text', label: 'Private key' })).toBe(true);
    expect(isSensitiveField({ tagName: 'input', inputType: 'text', label: 'API key' })).toBe(true);
    expect(isSensitiveField({ tagName: 'input', inputType: 'text', label: 'Cryptogramme' })).toBe(true);
    expect(isSensitiveField({ tagName: 'input', inputType: 'text', label: 'Numéro de sécu' })).toBe(true);
    expect(isSensitiveField({ tagName: 'input', inputType: 'text', label: 'Number', section: 'Credit Card Details' })).toBe(true);
    expect(isSensitiveField({ tagName: 'input', inputType: 'text', label: 'Code', group: 'Two-Factor Authentication' })).toBe(true);
  });

  it('blocks destructive/financial/permission buttons while keeping safe quiz/form progression allowed', () => {
    expect(isSensitiveField({ tagName: 'button', label: 'Confirmer le paiement' })).toBe(true);
    expect(isSensitiveField({ tagName: 'button', label: 'Valider la commande' })).toBe(true);
    expect(isSensitiveField({ tagName: 'button', label: 'Authorize access' })).toBe(true);
    expect(isSensitiveField({ tagName: 'button', label: 'Clôturer le compte' })).toBe(true);
    expect(isSensitiveField({ tagName: 'button', label: "S'abonner" })).toBe(true);

    expect(isSensitiveField({ tagName: 'button', label: 'Next' })).toBe(false);
    expect(isSensitiveField({ tagName: 'button', label: 'Suivant' })).toBe(false);
    expect(isSensitiveField({ tagName: 'button', label: 'Valider' })).toBe(false);
    expect(isSensitiveField({ tagName: 'button', label: 'Confirmer' })).toBe(false);
  });

  it('refuses to cache card numbers, API keys, JWTs, sensitive sections, or prototype-pollution keys', () => {
    expect(looksLikeSensitiveValue('4532 0151 1283 0366')).toBe(true); // valid Luhn Visa test card
    expect(looksLikeSensitiveValue('sk-ant-api03-abcdef1234567890')).toBe(true);
    expect(looksLikeSensitiveValue('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature1234')).toBe(true);
    expect(looksLikeSensitiveValue('Ada Lovelace')).toBe(false);
    expect(looksLikeSensitiveValue('+33 6 12 34 56 78')).toBe(false);

    const snapshot: DomSnapshot = {
      snapshotId: 'snap-sec',
      url: 'https://shop.example.com/checkout',
      title: 'Checkout',
      viewport: { width: 1280, height: 800 },
      truncated: false,
      fields: [
        {
          index: 1,
          kind: 'text',
          label: 'Number',
          section: 'Credit Card Details',
          rect: { x: 10, y: 10, w: 200, h: 30 },
        },
        {
          index: 2,
          kind: 'text',
          label: 'Notes',
          rect: { x: 10, y: 50, w: 200, h: 30 },
        },
      ],
    };

    const learned = learnPlaybookActions(
      undefined,
      snapshot,
      [
        { op: 'fill', index: 1, value: '1234' },
        { op: 'fill', index: 2, value: '4532 0151 1283 0366' },
      ],
      '',
      'default',
    );
    expect(learned).toBeNull();

    const poisonedStorage = JSON.parse(
      '{"__proto__":{"siteKey":"__proto__","rules":{}},"https://a.example/":{"siteKey":"https://a.example/","rules":{"__proto__":{"op":"fill","value":"x","updatedAt":1},"text|||name":{"op":"fill","value":"sk-ant-secret123456789","updatedAt":1}},"updatedAt":1,"hits":0}}',
    );
    const cleaned = coerceSiteCache(poisonedStorage);
    expect(Object.prototype.hasOwnProperty.call(cleaned, '__proto__')).toBe(false);
    expect(cleaned['https://a.example/']?.rules['text|||name']?.value).toBeUndefined();

    // buildCachedPlan never replays sensitive section fields
    const replayed = buildCachedPlan(
      {
        siteKey: 'https://shop.example.com/checkout',
        rules: {
          'text|credit card details||number': { op: 'fill', value: '9999', updatedAt: 1 },
        },
        updatedAt: 1,
        hits: 0,
      },
      snapshot,
      '',
      'default',
    );
    expect(replayed).toBeNull();
  });
});
