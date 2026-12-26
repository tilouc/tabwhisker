import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const manifest = JSON.parse(readFileSync('public/manifest.json', 'utf8')) as {
  manifest_version: number;
  default_locale?: string;
  description?: string;
  background: { service_worker: string; type?: string };
  commands: Record<string, { suggested_key?: Record<string, string> }>;
  permissions: string[];
  optional_permissions?: string[];
  content_security_policy?: { extension_pages?: string };
  web_accessible_resources: { resources: string[]; use_dynamic_url?: boolean }[];
};

describe('manifest', () => {
  it('is a manifest v3 extension with a module service worker', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.background.service_worker).toBe('background.js');
    expect(manifest.background.type).toBe('module');
  });

  it('declares active shortcuts for window toggle, capture, and autofill within chrome’s 4-suggested-key cap', () => {
    expect(Object.keys(manifest.commands).sort()).toEqual([
      'autofill',
      'autofill-page',
      'capture',
      'toggle-window',
    ]);
    expect(manifest.commands.autofill?.suggested_key?.default).toBe('Alt+Shift+F');
    expect(manifest.commands['autofill-page']?.suggested_key?.default).toBe('Alt+Shift+G');
    const suggestedCount = Object.values(manifest.commands).filter(
      (entry) => Boolean(entry.suggested_key),
    ).length;
    expect(suggestedCount).toBeLessThanOrEqual(4);
  });

  it('exposes only panel.html using dynamic URLs to block static fingerprinting and embedding', () => {
    const exposed = manifest.web_accessible_resources.flatMap((entry) => entry.resources);
    expect(exposed).toEqual(['panel.html']);
    expect(manifest.web_accessible_resources.every((entry) => entry.use_dynamic_url === true)).toBe(
      true,
    );
  });

  it('locks down extension_pages CSP against inline scripts, eval, objects, and form exfiltration', () => {
    const csp = manifest.content_security_policy?.extension_pages ?? '';
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
  });

  it('keeps default manifest chrome-web-store safe with minimal permissions', () => {
    expect([...manifest.permissions].sort()).toEqual([
      'activeTab',
      'contextMenus',
      'scripting',
      'storage',
    ]);
    expect(manifest.optional_permissions ?? []).not.toContain('debugger');
    expect(manifest.description).toBe(
      'a quiet floating copilot that reads the page, answers, and fills it in.',
    );
  });

  it('declares default_locale and localized context menu messages for all 9 locales', () => {
    expect(manifest.default_locale).toBe('en');
    expect(manifest.description?.length ?? 0).toBeLessThanOrEqual(132);
    for (const locale of ['en', 'fr', 'es', 'de', 'it', 'pt_BR', 'ja', 'ko', 'zh_CN']) {
      const file = `public/_locales/${locale}/messages.json`;
      expect(existsSync(file), file).toBe(true);
      const messages = JSON.parse(readFileSync(file, 'utf8')) as Record<string, { message?: string }>;
      for (const key of [
        'contextMenuAskSelection',
        'contextMenuFillWholePage',
        'contextMenuFillThisScreen',
      ]) {
        expect(messages[key]?.message?.trim().length, `${locale}.${key}`).toBeGreaterThan(0);
      }
      expect(messages.contextMenuAskSelection?.message).toContain('%s');
    }
  });
});
