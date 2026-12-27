// builds the extension into dist/ in two passes, because the content script
// cannot be an es module while the service worker and the ui can.
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cpSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

function run(cmd, args) {
  const r = spawnSync(cmd, args, {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

run('node', ['scripts/icons.mjs']);
run('npx', ['vite', 'build', '--config', 'vite.config.ts']);
run('npx', ['vite', 'build', '--config', 'vite.content.config.ts']);

// vite keeps the html at its source-relative path; the manifest wants it at the
// root of dist/.
const nested = resolve(root, 'dist/src/app/index.html');
if (existsSync(nested)) {
  mkdirSync(resolve(root, 'dist'), { recursive: true });
  renameSync(nested, resolve(root, 'dist/panel.html'));
  rmSync(resolve(root, 'dist/src'), { recursive: true, force: true });
}
cpSync(resolve(root, 'logo.png'), resolve(root, 'dist/logo.png'));

console.log('\nbuilt -> dist/ (store-safe build; load with chrome://extensions > load unpacked)');
