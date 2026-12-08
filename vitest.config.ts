import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    setupFiles: ['./vitest.setup.ts'],
    // The end-to-end server tests run a whole Desk on PGlite.
    testTimeout: 20_000,
    include: ['packages/**/test/**/*.test.ts', 'apps/web/src/**/*.test.ts'],
  },
})
