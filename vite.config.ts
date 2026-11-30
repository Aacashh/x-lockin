import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { build, defineConfig, type Plugin } from 'vite';

/**
 * Custom Vite plugin to emit `dist/content.js` as a self-contained IIFE bundle
 * (required for Chrome MV3 content scripts) and copy `dist/content.css`.
 */
function buildMv3ContentScriptPlugin(): Plugin {
  let ran = false;
  return {
    name: 'x-lockin-mv3-content',
    async closeBundle() {
      // Prevent infinite recursion when the nested Vite build runs
      if (ran) return;
      ran = true;

      const outDir = resolve(__dirname, 'dist');
      if (!existsSync(outDir)) {
        mkdirSync(outDir, { recursive: true });
      }

      await build({
        configFile: false,
        publicDir: false,
        logLevel: 'silent',
        build: {
          emptyOutDir: false,
          outDir,
          minify: 'esbuild',
          lib: {
            entry: resolve(__dirname, 'src/content/index.ts'),
            name: 'XLockInContent',
            formats: ['iife'],
            fileName: () => 'content.js',
          },
          rollupOptions: {
            output: {
              entryFileNames: 'content.js',
              extend: true,
            },
          },
        },
      });

      copyFileSync(
        resolve(__dirname, 'src/content/styles.css'),
        resolve(outDir, 'content.css'),
      );
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [buildMv3ContentScriptPlugin()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      input: {
        popup: resolve(__dirname, 'src/popup/popup.html'),
        'service-worker': resolve(__dirname, 'src/background/service-worker.ts'),
      },
      output: {
        entryFileNames: (chunk) =>
          chunk.name === 'service-worker' ? 'service-worker.js' : 'assets/[name]-[hash].js',
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: 'assets/[name]-[hash][extname]',
      },
    },
  },
});
