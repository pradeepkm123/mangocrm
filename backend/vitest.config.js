import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    fileParallelism: false,
    testTimeout: 30000,
    hookTimeout: 120000,
    // Addresses of a real deployment stay out of tests, whatever your own .env says (set but empty,
    // so dotenv does not fill them in). Tests that need one set it themselves.
    // AI calls is off unless switched on; the tests cover it switched on (env.test.js checks it off).
    env: { NODE_ENV: 'test', PUBLIC_API_URL: '', RENDER_EXTERNAL_URL: '', STATIC_DIR: '', INVENTORY_MONGO_URI: '', INVENTORY_COMPANY: '', AI_CALLS_ENABLED: 'true' },
  },
});
