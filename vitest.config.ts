import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import gates from './harness/gates.json' with { type: 'json' };

export default defineConfig({
  plugins: [react()],
  test: {
    include: ['src/**/*.test.{ts,tsx}', 'harness/**/*.test.ts'],
    restoreMocks: true,
    setupFiles: ['harness/block-internet.setup.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}', 'harness/**/*.ts'],
      exclude: ['**/*.test.{ts,tsx}', ...gates.coverageExclusions.map(({ path }) => path)],
      reporter: ['text', 'html', 'json-summary'],
      thresholds: { 100: true, perFile: true },
    },
  },
});
