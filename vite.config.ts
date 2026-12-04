import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { defineConfig } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));

// main pass: the react ui (an extension page loaded in an iframe) and the
// service worker. both may be es modules, so rollup's default output is fine.
export default defineConfig({
  root: here,
  publicDir: resolve(here, 'public'),
  resolve: { alias: { '~': resolve(here, 'src') } },
  plugins: [react(), tailwind()],
  build: {
    outDir: resolve(here, 'dist'),
    emptyOutDir: true,
    target: 'chrome120',
    sourcemap: false,
    modulePreload: false,
    rollupOptions: {
      input: {
        panel: resolve(here, 'src/app/index.html'),
        background: resolve(here, 'src/background/index.ts'),
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
