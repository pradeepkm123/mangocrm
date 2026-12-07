import { defineConfig, devices } from '@playwright/test'

/**
 * End-to-end tests against a running stack (API on :4000 seeded with the demo org, Vite on :5173).
 * Credentials come from the environment, never from the repo: E2E_PASSWORD (the backend's DEMO_PASSWORD).
 * `webServer` starts both servers when they are not already running.
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: /.*\.spec\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: { baseURL: process.env.BASE_URL || 'http://localhost:5173', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } }],
  webServer: process.env.BASE_URL
    ? undefined
    : [
        { command: 'node src/server.js', cwd: '../backend', url: 'http://localhost:4000/api/v1/health', reuseExistingServer: true, timeout: 120_000 },
        { command: 'npx vite --port 5173 --strictPort', url: 'http://localhost:5173', reuseExistingServer: true, timeout: 60_000 },
      ],
})
