#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..');

const chartEntry = path.resolve(repoRoot, 'core/charts/plugin-sdk.ts');
const jarvisEntry = path.resolve(repoRoot, 'core/plugins/jarvis-sdk.ts');
const outDir = path.resolve(repoRoot, 'dist/plugin-sdk');

async function buildPluginSdk() {
  await build({
    configFile: false,
    root: repoRoot,
    logLevel: 'info',
    define: {
      'process.env.NODE_ENV': JSON.stringify('production')
    },
    build: {
      outDir,
      emptyOutDir: true,
      sourcemap: false,
      minify: 'esbuild',
      target: 'es2022',
      lib: {
        entry: chartEntry,
        name: 'CZeroChart',
        formats: ['es', 'umd'],
        fileName: (format) =>
          format === 'es' ? 'czero-chart.js' : 'czero-chart.umd.js'
      },
      rollupOptions: {
        output: {
          exports: 'named'
        }
      }
    }
  });

  await build({
    configFile: false,
    root: repoRoot,
    logLevel: 'info',
    define: {
      'process.env.NODE_ENV': JSON.stringify('production')
    },
    build: {
      outDir,
      emptyOutDir: false,
      sourcemap: false,
      minify: 'esbuild',
      target: 'es2022',
      lib: {
        entry: jarvisEntry,
        name: 'CZeroJarvis',
        formats: ['es', 'umd'],
        fileName: (format) =>
          format === 'es' ? 'czero-jarvis.js' : 'czero-jarvis.umd.js'
      },
      rollupOptions: {
        output: {
          exports: 'named'
        }
      }
    }
  });
}

buildPluginSdk().catch((err) => {
  console.error('[build-plugin-sdk] Failed to build shared plugin chart SDK:', err);
  process.exit(1);
});
