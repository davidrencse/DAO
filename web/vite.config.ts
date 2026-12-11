import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, '..', ''), ...loadEnv(mode, '.', ''), ...process.env }
  const target = env.DAO_API_ORIGIN ?? 'http://127.0.0.1:8010'
  const auth = env.DAO_API_KEY ? { Authorization: `Bearer ${env.DAO_API_KEY}` } : undefined
  const googleKey = env.DAO_GOOGLE_MAPS_KEY ?? ''
  return {
    plugins: [react()],
    define: { __PHOTO_TILES__: JSON.stringify(Boolean(googleKey)) },
    server: {
      port: 5317,
      proxy: {
        ...Object.fromEntries(['/api/v1', '/openapi.json', '/health'].map((p) => [p, { target, changeOrigin: true, headers: auth }])),
        '/dining': { target: 'https://api.dineoncampus.com', changeOrigin: true, rewrite: (p: string) => p.replace(/^\/dining/, '/v1'), headers: { 'User-Agent': 'Mozilla/5.0' } },
        '/gtiles': {
          target: 'https://tile.googleapis.com',
          changeOrigin: true,
          rewrite: (p: string) => { const rest = p.replace(/^\/gtiles/, ''); return rest + (rest.includes('?') ? '&' : '?') + 'key=' + encodeURIComponent(googleKey) },
        },
      },
    },
    worker: { format: 'es' },
  }
})
