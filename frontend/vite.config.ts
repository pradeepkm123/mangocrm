import path from 'node:path'
import { execSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, loadEnv } from 'vite'

/**
 * The MangoFlo backend on Render. A production build (npm run build) calls it, and `npm run dev:live`
 * runs this website on your computer against it. VITE_API_URL overrides it: set it empty to call the
 * address the website is served from, as the Docker image does (there the API serves the website).
 */
const LIVE_API = 'https://mangocrmbackend.onrender.com'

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

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, import.meta.dirname, 'VITE_')
  // In development the website calls its own address and the dev server passes /api and /socket.io on:
  // to https://mangocrmbackend.onrender.com by default, to http://localhost:4000 with --mode local (npm run dev:local), or to VITE_API_PROXY.
  const apiUrl = (env.VITE_API_URL ?? (command === 'build' ? LIVE_API : '')).trim().replace(/\/+$/, '')
  const apiTarget = env.VITE_API_PROXY || (mode === 'local' ? 'http://localhost:4000' : LIVE_API)
  return {
    plugins: [react(), tailwindcss()],
    define: {
      __APP_VERSION__: JSON.stringify(appVersion()),
      __BUILD_DATE__: JSON.stringify(new Date().toISOString()),
      __API_URL__: JSON.stringify(apiUrl),
    },
    resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
    server: {
      port: 5173,
      proxy: {
        '/api': { target: apiTarget, changeOrigin: true },
        '/socket.io': { target: apiTarget, ws: true, changeOrigin: true },
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('recharts') || id.includes('d3-')) return 'charts'
            if (id.includes('@dnd-kit')) return 'dnd'
            if (id.includes('leaflet')) return 'map'
            // PDF.js: only the Price List page loads it.
            if (id.includes('node_modules/pdfjs-dist/')) return 'pdf'
            // Android app only: left out of 'vendor' so it stays in the lazy chunk of
            // lib/native.ts and browsers never download it.
            if (id.includes('node_modules/@capacitor/')) return null
            if (id.includes('node_modules')) return 'vendor'
          },
        },
      },
    },
  }
})
