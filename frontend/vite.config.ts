import path from 'node:path'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

// The dev server proxies the API. Override the target with VITE_API_PROXY (e.g. when the API runs on another port).
const apiTarget = process.env.VITE_API_PROXY || 'http://localhost:4000'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: apiTarget, changeOrigin: true },
      '/socket.io': { target: apiTarget, ws: true },
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('recharts') || id.includes('d3-')) return 'charts'
          if (id.includes('@dnd-kit')) return 'dnd'
          if (id.includes('leaflet')) return 'map'
          if (id.includes('node_modules')) return 'vendor'
        },
      },
    },
  },
})
