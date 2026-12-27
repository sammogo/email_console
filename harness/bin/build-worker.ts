// Builds the cloud job into one file that Google Apps Script can run.
import { build } from 'esbuild';

await build({
  entryPoints: ['src/worker/main.ts'],
  outfile: 'dist/worker/Code.js',
  bundle: true,
  format: 'iife',
  globalName: 'Worker_',
  target: 'es2019',
  // Apps Script can only start functions declared at the top level.
  footer: { js: 'function runQueue() {\n  return Worker_.runQueue();\n}' },
});
