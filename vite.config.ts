import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base './' ทำให้เปิดได้ทั้งบน GitHub Pages และเครื่องตัวเอง
export default defineConfig({
  base: './',
  plugins: [react()],
  optimizeDeps: {
    exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/util', '@jsquash/webp'],
  },
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 2000,
  },
});
