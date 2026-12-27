import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// MediaPipe's segmentation runtime (virtual meeting backgrounds) is served from /mediapipe,
// copied out of node_modules so the 14 MB wasm never has to be committed.
const MP_DIR = path.resolve('node_modules/@mediapipe/tasks-vision/wasm');
const MP_FILES = ['vision_wasm_internal.js', 'vision_wasm_internal.wasm'];
const mediapipeWasm = () => ({
  name: 'mediapipe-wasm',
  configureServer(server) {
    server.middlewares.use((req, res, next) => {
      const f = MP_FILES.find((n) => req.url?.split('?')[0] === `/mediapipe/${n}`);
      if (!f) return next();
      res.setHeader('Content-Type', f.endsWith('.wasm') ? 'application/wasm' : 'text/javascript');
      fs.createReadStream(path.join(MP_DIR, f)).pipe(res);
    });
  },
  generateBundle() {
    MP_FILES.forEach((n) => {
      const source = fs.readFileSync(path.join(MP_DIR, n));
      this.emitFile({ type: 'asset', fileName: `mediapipe/${n}`, source });
      // unpacked in the browser (bgEffects.js): the web server sends .wasm uncompressed
      if (n.endsWith('.wasm')) this.emitFile({ type: 'asset', fileName: `mediapipe/${n}.gz`, source: zlib.gzipSync(source, { level: 9 }) });
    });
  },
});

const API = process.env.VITE_DEV_API || 'http://localhost:5000';

export default defineConfig({
  plugins: [react(), mediapipeWasm()],
  server: {
    port: 5173,
    proxy: { '/api': API, '/uploads': API, '/assets': API },
  },
  build: {
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks: {
          react: ['react', 'react-dom', 'react-router-dom'],
          charts: ['recharts'],
          editor: ['react-quill-new'],
          motion: ['framer-motion'],
        },
      },
    },
  },
});
