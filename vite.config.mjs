import { defineConfig } from 'vite';
// `npm run dev` serves the pages with hot reload and forwards the API and sign-in to
// the local Worker (npm run stack:start, port 8787).
const worker = 'http://127.0.0.1:8787';
export default defineConfig({
  server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy: { '/api': worker, '/auth': worker } },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true },
  build: { target: 'es2022', sourcemap: false },
});
