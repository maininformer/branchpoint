import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const apiPort = process.env.BRANCHPOINT_PORT ?? '8787';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5273,
    strictPort: true,
    // Proxying keeps the browser on one origin, so there is no CORS story and
    // no second URL to remember.
    proxy: {
      '/api': {
        target: `http://localhost:${apiPort}`,
        changeOrigin: true,
      },
    },
  },
});
