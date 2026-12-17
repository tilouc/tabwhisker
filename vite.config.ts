import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import tailwind from '@tailwindcss/vite';
import { defineConfig } from 'vite';

const here = dirname(fileURLToPath(import.meta.url));
const buildId = process.env.TABWHISKER_BUILD_ID || String(Date.now());

// main pass: the react ui (an extension page loaded in an iframe) and the
// service worker. both may be es modules, so rollup's default output is fine.
export default defineConfig({
  root: here,
  publicDir: resolve(here, 'public'),
  resolve: { alias: { '~': resolve(here, 'src') } },
  define: {
    __TABWHISKER_BUILD_ID__: JSON.stringify(buildId),
  },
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
        manualChunks(id) {
          // Keep UI-only libraries (React, i18n) out of shared worker chunks so
          // the MV3 service worker wakes in milliseconds without parsing React.
          if (id.includes('/node_modules/react/') || id.includes('/node_modules/react-dom/') || id.includes('/node_modules/scheduler/')) {
            return 'react-vendor';
          }
          if (id.includes('/src/shared/i18n.ts')) {
            return 'i18n';
          }
          return undefined;
        },
      },
    },
  },
});
