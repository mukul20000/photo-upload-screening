// #secure
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// The dev server proxies /api to the Express API so the browser sees one origin
// (no CORS needed locally). Production: serve the built assets and route /api to the API
// behind the same origin, with the CSP documented in the README.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: process.env.VITE_API_PROXY_TARGET ?? 'http://localhost:4000', changeOrigin: false },
    },
  },
  // heic2any (~1.3 MB) is lazy-loaded only when a HEIC file is selected.
  build: { sourcemap: false, chunkSizeWarningLimit: 1500 },
});
// #secure
