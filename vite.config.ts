import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { build, defineConfig, type Plugin } from 'vite';
import models from './scripts/cpu-models.json';

function bundleCpuAssets(): Plugin {
  const name = (process.env.X_LOCKIN_MODEL ?? 'l6') as keyof typeof models;
  const model = models[name];
  if (!model) throw new Error('Unknown CPU model ' + name);
  return {
    name: 'x-lockin-cpu-assets',
    writeBundle({ dir }) {
      const out = resolve(dir ?? 'dist');
      mkdirSync(resolve(out, 'model'), { recursive: true });
      for (const [file, asset] of Object.entries(model.files)) {
        const source = resolve('.model-cache', name, file);
        if (!existsSync(source)) throw new Error('Run npm run models -- ' + name + ' before building.');
        const bytes = readFileSync(source);
        if (createHash('sha256').update(bytes).digest('hex') !== asset.sha256) throw new Error('Invalid model asset ' + source);
        writeFileSync(resolve(out, 'model', file), bytes);
      }
      writeFileSync(resolve(out, 'model/config.json'), JSON.stringify({
        id: model.repository + '@' + model.revision, mode: model.mode, tokens: model.tokens, calibration: model.calibration,
      }));
      for (const [source, name] of [
        ['vendor/ORT-LICENSE.txt', 'onnx-runtime-license.txt'],
        ['vendor/CPU-MODEL-NOTICES.txt', 'model-notices.txt'],
        ['vendor/APACHE-2.0.txt', 'apache-2.0.txt'],
      ]) copyFileSync(resolve(source), resolve(out, 'model', name));
    },
  };
}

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
  plugins: [bundleCpuAssets(), buildMv3ContentScriptPlugin()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: {
      input: {
        popup: resolve(__dirname, 'src/popup/popup.html'),
        preferences: resolve(__dirname, 'src/options/preferences.html'),
        inference: resolve(__dirname, 'src/offscreen/cpu.html'),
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
