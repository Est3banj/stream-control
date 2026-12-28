import { defineConfig } from '@playwright/test';

const origin = 'http://127.0.0.1:4175';

export default defineConfig({
  testDir: './smoke',
  testMatch: '*.smoke.ts',
  outputDir: 'node_modules/.cache/playwright',
  use: {
    baseURL: origin,
    channel: 'chrome',
    serviceWorkers: 'block',
  },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 4175 --strictPort',
    url: `${origin}/app/`,
    reuseExistingServer: false,
    env: {
      VITE_FIREBASE_API_KEY: 'smoke-test-key',
      VITE_FIREBASE_AUTH_DOMAIN: 'smoke-test.invalid',
      VITE_FIREBASE_PROJECT_ID: 'smoke-test',
      VITE_FIREBASE_STORAGE_BUCKET: 'smoke-test.invalid',
      VITE_FIREBASE_MESSAGING_SENDER_ID: '123456789',
      VITE_FIREBASE_APP_ID: '1:123456789:web:smoketest',
      VITE_FIREBASE_MEASUREMENT_ID: 'G-SMOKETEST',
    },
  },
});
