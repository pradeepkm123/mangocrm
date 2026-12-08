import path from 'node:path'
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

// The dev server proxies the API. Override the target with VITE_API_PROXY (e.g. when the API runs on another port).
const apiTarget = process.env.VITE_API_PROXY || 'http://localhost:4000'

/**
 * Version shown in Settings: VITE_APP_VERSION when set (e.g. by CI), otherwise package.json's
 * major.minor with the git commit count as the last part, otherwise package.json's version.
 */
function appVersion() {
  if (process.env.VITE_APP_VERSION) return process.env.VITE_APP_VERSION
  const pkg = JSON.parse(readFileSync(path.resolve(import.meta.dirname, 'package.json'), 'utf8')) as { version: string }
  try {
    const count = execSync('git rev-list --count HEAD', { cwd: import.meta.dirname, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
    if (/^\d+$/.test(count)) return `${pkg.version.split('.').slice(0, 2).join('.')}.${count}`
  } catch {
    // Not a git checkout (e.g. a Docker build context): fall back to package.json.
  }
  return pkg.version
}

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: {
    __APP_VERSION__: JSON.stringify(appVersion()),
    __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
  },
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
