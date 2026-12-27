import { existsSync, readFileSync } from 'node:fs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

const EXPECTED_VERSION = '1.0.0';
const EXPECTED_DESCRIPTION =
  'never type the same thing twice. a cat remembers your answers and fills your forms. your answers stay in your browser.';

const manifest = JSON.parse(readFileSync('public/manifest.json', 'utf8')) as {
  manifest_version: number;
  version?: string;
  default_locale?: string;
  description?: string;
  background: { service_worker: string; type?: string };
  commands: Record<string, { suggested_key?: Record<string, string> }>;
  permissions: string[];
  optional_permissions?: string[];
  content_security_policy?: { extension_pages?: string };
  web_accessible_resources: { resources: string[]; use_dynamic_url?: boolean }[];
};

const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as {
  version?: string;
  description?: string;
  scripts?: Record<string, string>;
};

const pkgLock = JSON.parse(readFileSync('package-lock.json', 'utf8')) as {
  version?: string;
  packages?: Record<string, { version?: string }>;
};

describe('manifest', () => {
  it('is a manifest v3 extension with a module service worker', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.background.service_worker).toBe('background.js');
    expect(manifest.background.type).toBe('module');
  });

  it('declares active shortcuts for window toggle, capture, and autofill within chrome’s 4-suggested-key cap', () => {
    expect(Object.keys(manifest.commands).sort()).toEqual([
      'autofill-page',
      'capture',
      'toggle-window',
    ]);
    expect(manifest.commands['autofill-page']?.suggested_key?.default).toBe('Alt+Shift+F');
    expect(manifest.commands['autofill-page']?.suggested_key?.mac).toBe('Alt+Shift+F');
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
    expect(manifest.description).toBe(EXPECTED_DESCRIPTION);
    expect(pkg.description).toBe(EXPECTED_DESCRIPTION);
  });

  it('keeps version 1.0.0 identical in package.json, package-lock.json and manifest.json', () => {
    expect(manifest.version).toBe(EXPECTED_VERSION);
    expect(pkg.version).toBe(EXPECTED_VERSION);
    expect(pkgLock.version).toBe(EXPECTED_VERSION);
    expect(pkgLock.packages?.['']?.version).toBe(EXPECTED_VERSION);
    expect(pkg.scripts?.zip).toBe('node scripts/zip.mjs');
  });

  it('builds a valid store zip with manifest.json at the root and no maps, tests or secrets', async () => {
    const zipModulePath = '../scripts/zip.mjs';
    const { buildZipBuffer } = (await import(zipModulePath)) as {
      buildZipBuffer: (dir: string) => { buffer: Buffer; entries: string[] };
    };
    const dir = mkdtempSync(join(tmpdir(), 'tw-zip-test-'));
    try {
      writeFileSync(
        join(dir, 'manifest.json'),
        JSON.stringify({ manifest_version: 3, version: '1.0.0', permissions: ['storage'] }),
      );
      writeFileSync(join(dir, 'background.js'), 'console.log("ok");\n');
      const { buffer, entries } = buildZipBuffer(dir);
      expect(entries).toEqual(['background.js', 'manifest.json']);
      // Check PKZIP local file header signature at byte 0 and EOCD near end
      expect(buffer.readUInt32LE(0)).toBe(0x04034b50);
      const eocdOffset = buffer.length - 22;
      expect(buffer.readUInt32LE(eocdOffset)).toBe(0x06054b50);
      expect(buffer.readUInt16LE(eocdOffset + 10)).toBe(2);

      // Verify first entry decompresses cleanly with node:zlib
      const nameLen = buffer.readUInt16LE(26);
      const extraLen = buffer.readUInt16LE(28);
      const compSize = buffer.readUInt32LE(18);
      const dataStart = 30 + nameLen + extraLen;
      const inflated = inflateRawSync(buffer.subarray(dataStart, dataStart + compSize)).toString('utf8');
      expect(inflated).toBe('console.log("ok");\n');

      // Reject forbidden files (.map, secrets, tests)
      writeFileSync(join(dir, 'background.js.map'), '{}');
      expect(() => buildZipBuffer(dir)).toThrow(/\.map/i);
      rmSync(join(dir, 'background.js.map'));

      writeFileSync(join(dir, 'tabwhisker.docx'), 'secret');
      expect(() => buildZipBuffer(dir)).toThrow(/tabwhisker\.docx/i);
      rmSync(join(dir, 'tabwhisker.docx'));

      writeFileSync(join(dir, 'foo.test.js'), 'test');
      expect(() => buildZipBuffer(dir)).toThrow(/test/i);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('declares default_locale and localized context menu messages for all 9 locales', () => {
    expect(manifest.default_locale).toBe('en');
    expect(manifest.description?.length ?? 0).toBeLessThanOrEqual(132);
    for (const locale of ['en', 'fr', 'es', 'de', 'it', 'pt_BR', 'ja', 'ko', 'zh_CN']) {
      const file = `public/_locales/${locale}/messages.json`;
      expect(existsSync(file), file).toBe(true);
      const messages = JSON.parse(readFileSync(file, 'utf8')) as Record<string, { message?: string }>;
      for (const key of ['contextMenuAskSelection', 'contextMenuFillWholePage']) {
        expect(messages[key]?.message?.trim().length, `${locale}.${key}`).toBeGreaterThan(0);
      }
      expect(messages.contextMenuFillThisScreen).toBeUndefined();
      expect(messages.contextMenuAskSelection?.message).toContain('%s');
    }
  });
});
