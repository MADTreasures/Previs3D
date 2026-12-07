import { defineConfig, type Plugin } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));

/**
 * Stellt die Decoder für komprimierte glTF-Dateien (Draco, Basis/KTX2) lokal bereit.
 * Die Dateien stammen unverändert aus dem installierten three-Paket und werden weder
 * aus dem Netz geladen noch ins Repository kopiert.
 */
const VENDOR_FILES: Record<string, string> = {
  'vendor/draco/draco_decoder.js': 'three/examples/jsm/libs/draco/gltf/draco_decoder.js',
  'vendor/draco/draco_decoder.wasm': 'three/examples/jsm/libs/draco/gltf/draco_decoder.wasm',
  'vendor/draco/draco_wasm_wrapper.js': 'three/examples/jsm/libs/draco/gltf/draco_wasm_wrapper.js',
  'vendor/basis/basis_transcoder.js': 'three/examples/jsm/libs/basis/basis_transcoder.js',
  'vendor/basis/basis_transcoder.wasm': 'three/examples/jsm/libs/basis/basis_transcoder.wasm',
};

function vendorDecoders(): Plugin {
  const mime = (file: string) => (file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
  const serve = (url: string | undefined, res: import('node:http').ServerResponse, next: () => void) => {
    const path = (url ?? '').split('?')[0].replace(/^\//, '');
    const source = VENDOR_FILES[path];
    if (!source) return next();
    const file = resolve(root, 'node_modules', source);
    if (!existsSync(file)) return next();
    res.setHeader('Content-Type', mime(file));
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.end(readFileSync(file));
  };
  return {
    name: 'previs-vendor-decoders',
    configureServer(server) {
      server.middlewares.use((req, res, next) => serve(req.url, res, next));
    },
    configurePreviewServer(server) {
      server.middlewares.use((req, res, next) => serve(req.url, res, next));
    },
    generateBundle() {
      for (const [fileName, source] of Object.entries(VENDOR_FILES)) {
        this.emitFile({ type: 'asset', fileName, source: readFileSync(resolve(root, 'node_modules', source)) });
      }
    },
  };
}

export default defineConfig({
  plugins: [react(), vendorDecoders()],
  // Relative Pfade, damit der Build auch aus einem Unterordner ausgeliefert werden kann.
  base: './',
  server: { port: 5173, strictPort: false },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
