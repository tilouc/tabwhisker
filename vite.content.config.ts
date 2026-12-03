import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));

// second pass: the content script. chrome does not load content scripts as es
// modules, so this one is bundled into a single self-contained iife file.
export default defineConfig({
  root: here,
  publicDir: false,
  resolve: { alias: { '~': resolve(here, 'src') } },
  build: {
    outDir: resolve(here, 'dist'),
    emptyOutDir: false,
    target: 'chrome120',
    sourcemap: false,
    lib: {
      entry: resolve(here, 'src/content/inject.ts'),
      formats: ['iife'],
      name: 'tabwhisker',
      fileName: () => 'content.js',
    },
  },
});
