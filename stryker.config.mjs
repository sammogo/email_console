import gates from './harness/gates.json' with { type: 'json' };

/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: 'vitest',
  plugins: ['@stryker-mutator/vitest-runner'],
  coverageAnalysis: 'perTest',
  mutate: gates.criticalCode,
  thresholds: { high: 100, low: gates.mutationScore, break: gates.mutationScore },
  reporters: ['clear-text', 'html'],
  clearTextReporter: { allowColor: false, reportTests: false },
  htmlReporter: { fileName: 'reports/mutation.html' },
  concurrency: 4,
  ignorePatterns: ['dist', 'coverage', 'reports', '.tools', 'docs', '.claude'],
};
