import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));
const backendPort = process.env.PORT || '4310';

/**
 * Keeps the 13 MB Sherpa WASM binary out of `dist/web/assets/` so the desktop
 * installer and hot-update bundles stay small. At runtime the browser/WebView
 * loads `/api/addons/voice-asr/asr.wasm` (served transparently from local
 * `node_modules` in dev mode or from on-demand downloaded addons in desktop mode).
 */
function decoupleVoiceAsrAssetsPlugin(): Plugin {
  const WASM_URL_EXPR = /new URL\(\s*["']\.\/prebuilt\/asr\.wasm["']\s*,\s*import\.meta\.url\s*\)\.toString\(\)/g;
  return {
    name: 'czero-decouple-voice-asr-assets',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('@sherpaw/asr')) return null;
      if (!WASM_URL_EXPR.test(code)) return null;
      WASM_URL_EXPR.lastIndex = 0;
      return {
        code: code.replace(WASM_URL_EXPR, '"/api/addons/voice-asr/asr.wasm"'),
        map: null
      };
    }
  };
}

export default defineConfig({
  plugins: [decoupleVoiceAsrAssetsPlugin(), react()],
  worker: {
    format: 'es',
    plugins: () => [decoupleVoiceAsrAssetsPlugin()]
  },
  optimizeDeps: { exclude: ['@sherpaw/asr'] },
  root: path.resolve(repoRoot, 'core/web'),
  build: {
    outDir: path.resolve(repoRoot, 'dist/web'),
    emptyOutDir: true,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Keep the geometry library separately cacheable from the lazy WebGL renderer.
          if (id.endsWith('/three/build/three.core.js')) return 'three-core';
          if (id.includes('/node_modules/echarts/') || id.includes('/node_modules/zrender/')) {
            return 'echarts-core';
          }
        }
      }
    }
  },
  server: {
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${backendPort}`,
        changeOrigin: true
      },
      '/manifest.webmanifest': {
        target: `http://127.0.0.1:${backendPort}`,
        changeOrigin: true
      }
    }
  }
});
