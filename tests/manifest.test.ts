import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const manifest = JSON.parse(readFileSync('public/manifest.json', 'utf8')) as {
  manifest_version: number;
  background: { service_worker: string; type?: string };
  commands: Record<string, { suggested_key?: Record<string, string> }>;
  permissions: string[];
  optional_permissions?: string[];
  web_accessible_resources: { resources: string[] }[];
};

describe('manifest', () => {
  it('is a manifest v3 extension with a module service worker', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.background.service_worker).toBe('background.js');
    expect(manifest.background.type).toBe('module');
  });

  it('declares the core shortcuts plus default direct autofill within chrome’s 4-suggested-key cap', () => {
    expect(Object.keys(manifest.commands).sort()).toEqual([
      'autofill',
      'capture',
      'reset',
      'solve',
      'toggle-window',
    ]);
    expect(manifest.commands.autofill?.suggested_key?.default).toBe('Alt+Shift+F');
    const suggestedCount = Object.values(manifest.commands).filter(
      (entry) => Boolean(entry.suggested_key),
    ).length;
    expect(suggestedCount).toBeLessThanOrEqual(4);
  });

  it('exposes the ui page to pages it is injected into', () => {
    const exposed = manifest.web_accessible_resources.flatMap((entry) => entry.resources);
    expect(exposed).toContain('panel.html');
  });

  it('keeps default manifest chrome-web-store safe (no debugger permission)', () => {
    for (const permission of ['activeTab', 'scripting', 'storage', 'contextMenus']) {
      expect(manifest.permissions).toContain(permission);
    }
    expect(manifest.permissions).not.toContain('debugger');
    expect(manifest.optional_permissions ?? []).not.toContain('debugger');
  });
});
