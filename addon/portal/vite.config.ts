import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Built into the Python package, which serves it at /portal/ (web/portal.py).
// `base: './'` keeps every asset URL relative, so the same build also works
// under an HA Ingress prefix.
export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    outDir: '../petkit_local/web/portal_dist',
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    // `npm run dev` against a local add-on: PETKIT_DEV_TARGET=http://127.0.0.1:8099
    proxy: Object.fromEntries(
      ['/api', '/portal/api', '/live'].map((p) => [p, { target: process.env.PETKIT_DEV_TARGET || 'http://127.0.0.1:8099', changeOrigin: false }]),
    ),
  },
});
