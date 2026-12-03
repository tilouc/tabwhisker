import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const manifest = JSON.parse(readFileSync('public/manifest.json', 'utf8')) as {
  manifest_version: number;
  background: { service_worker: string; type?: string };
  commands: Record<string, unknown>;
  permissions: string[];
  web_accessible_resources: { resources: string[] }[];
};

describe('manifest', () => {
  it('is a manifest v3 extension with a module service worker', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.background.service_worker).toBe('background.js');
    expect(manifest.background.type).toBe('module');
  });

  it('declares the four shortcuts the spec asks for', () => {
    expect(Object.keys(manifest.commands).sort()).toEqual([
      'capture',
      'reset',
      'solve',
      'toggle-window',
    ]);
  });

  it('exposes the ui page to pages it is injected into', () => {
    const exposed = manifest.web_accessible_resources.flatMap((entry) => entry.resources);
    expect(exposed).toContain('panel.html');
  });

  it('can capture, inject and store', () => {
    for (const permission of ['activeTab', 'scripting', 'storage', 'contextMenus']) {
      expect(manifest.permissions).toContain(permission);
    }
  });
});
