import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/rules/**/*.test.ts'],
    setupFiles: ['harness/block-internet.setup.ts'],
    // The tests share one database, so they run one file at a time.
    fileParallelism: false,
  },
});
