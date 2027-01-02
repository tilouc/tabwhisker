import { existsSync, readFileSync } from 'node:fs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

const EXPECTED_VERSION = '1.0.0';
const EXPECTED_DESCRIPTION =
  'one key for the boring part of websites: a cat fills your forms and rejects cookie banners. your answers stay in your browser.';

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

  it('declares only the toggle-window command', () => {
    expect(Object.keys(manifest.commands)).toEqual(['toggle-window']);
    expect(manifest.commands['toggle-window']?.suggested_key?.default).toBe('Alt+Shift+W');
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
      'scripting',
      'storage',
    ]);
    expect(manifest.optional_permissions ?? []).not.toContain('debugger');
    expect(manifest.default_locale).toBeUndefined();
    expect(existsSync('public/_locales')).toBe(false);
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
      expect(buffer.readUInt32LE(0)).toBe(0x04034b50);
      const eocdOffset = buffer.length - 22;
      expect(buffer.readUInt32LE(eocdOffset)).toBe(0x06054b50);
      expect(buffer.readUInt16LE(eocdOffset + 10)).toBe(2);

      const nameLen = buffer.readUInt16LE(26);
      const extraLen = buffer.readUInt16LE(28);
      const compSize = buffer.readUInt32LE(18);
      const dataStart = 30 + nameLen + extraLen;
      const inflated = inflateRawSync(buffer.subarray(dataStart, dataStart + compSize)).toString('utf8');
      expect(inflated).toBe('console.log("ok");\n');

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
});
