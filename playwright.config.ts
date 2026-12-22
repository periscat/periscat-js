import { defineConfig } from '@playwright/test'

const PAGE_PORT = process.env.E2E_PAGE_PORT ?? '47831'

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: { baseURL: `http://127.0.0.1:${PAGE_PORT}`, browserName: 'chromium' },
  projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
  webServer: {
    command: 'pnpm --filter @periscat/web build && node e2e/server.ts',
    url: `http://127.0.0.1:${PAGE_PORT}/`,
    reuseExistingServer: false,
    timeout: 60_000,
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
  },
})
