import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5317,
    proxy: { '/api': { target: process.env.DAO_API_ORIGIN ?? 'http://127.0.0.1:8010', changeOrigin: true, rewrite: (p) => p.replace(/^\/api/, '') } },
  },
  worker: { format: 'es' },
})
