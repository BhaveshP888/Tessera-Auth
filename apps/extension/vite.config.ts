import fs from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { build, defineConfig, loadEnv, type Plugin } from 'vite';
import { isLocalhostPattern, parseAllowedBridgeOrigins } from './scripts/manifest.js';

function contentBridgeIifePlugin(): Plugin {
  return {
    name: 'tessera-content-bridge-iife',
    async closeBundle() {
      await build({
        configFile: false,
        publicDir: false,
        build: {
          outDir: resolve(__dirname, 'dist'),
          emptyOutDir: false,
          lib: {
            entry: resolve(__dirname, 'src/content-bridge.ts'),
            formats: ['iife'],
            name: 'TesseraContentBridge',
            fileName: () => 'content-bridge.js',
          },
          rollupOptions: {
            output: {
              inlineDynamicImports: true,
            },
          },
        },
      });
    },
  };
}

function manifestOriginsPlugin(allowedHttpsOrigins: string[]): Plugin {
  return {
    name: 'tessera-manifest-origins',
    closeBundle() {
      const manifestPath = resolve(__dirname, 'dist/manifest.json');
      if (!fs.existsSync(manifestPath)) return;
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as Record<string, unknown>;
      if (Array.isArray(manifest['content_scripts'])) {
        for (const script of manifest['content_scripts'] as Array<Record<string, unknown>>) {
          if (!Array.isArray(script['matches'])) continue;
          const localhostMatches = (script['matches'] as string[]).filter((m) =>
            isLocalhostPattern(m),
          );
          script['matches'] = Array.from(
            new Set([
              ...localhostMatches,
              ...allowedHttpsOrigins.map((origin) => `${origin}/*`),
            ]),
          );
        }
      }
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf-8');
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, __dirname, '');
  const allowedHttpsOrigins = parseAllowedBridgeOrigins(env['VITE_ALLOWED_BRIDGE_ORIGINS']);
  return {
    base: './',
    plugins: [react(), manifestOriginsPlugin(allowedHttpsOrigins), contentBridgeIifePlugin()],
    build: {
      outDir: 'dist',
      emptyOutDir: true,
      rollupOptions: {
        input: {
          popup: resolve(__dirname, 'popup.html'),
          sidepanel: resolve(__dirname, 'sidepanel.html'),
          background: resolve(__dirname, 'src/background.ts'),
        },
        output: {
          entryFileNames: '[name].js',
          chunkFileNames: 'chunks/[name]-[hash].js',
          assetFileNames: 'assets/[name]-[hash].[ext]',
        },
      },
    },
  };
});
