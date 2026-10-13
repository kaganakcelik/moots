import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    // Each integration test boots an in-process Postgres, which takes a moment.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
