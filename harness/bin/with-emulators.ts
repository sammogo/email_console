// Usage: node harness/bin/with-emulators.ts "<command>" [arguments for the last npm script in it]
// Runs a command while the local Firebase emulators are running.
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { delimiter, dirname, join, resolve } from 'node:path';
import { giveTurnBack, takeTurn } from '../lib/turn.ts';

// Copies of the project for other tickets share this folder.
const shared = resolve(
  execFileSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8' }).trim(),
);
const tools = join(dirname(shared), '.tools');

const portable = [join(tools, 'jre/bin'), join(tools, 'jre/Contents/Home/bin')];
const path = [...portable.filter((folder) => existsSync(folder)), process.env.PATH].join(delimiter);
const env: NodeJS.ProcessEnv = { ...process.env };
// Windows may call it "Path". Two different spellings would confuse it.
for (const name of Object.keys(env)) if (name.toUpperCase() === 'PATH') delete env[name];
env.PATH = path;

if (spawnSync('java', ['-version'], { env }).status !== 0) {
  console.error('Java is missing. Run "npm run setup:java" once.');
  process.exit(1);
}
const [, , script, ...more] = process.argv;
const inside = more.length > 0 ? `${script} -- ${more.join(' ')}` : script;
const command = `npx firebase emulators:exec --project demo-email-console --only auth,firestore "${inside}"`;
// VS Code can start in "c:" instead of "C:", which breaks Vitest.
const cwd = realpathSync.native('.');

// The emulators and the app always use the same ports, so only one copy can run them at a time.
const turn = join(shared, 'emulators.turn');
const isRunning = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
if (!takeTurn(turn, process.pid, isRunning)) {
  console.log('Waiting for the emulators, because another ticket uses them.');
  do Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
  while (!takeTurn(turn, process.pid, isRunning));
}
process.on('exit', () => giveTurnBack(turn, process.pid));

const { status } = spawnSync(command, { env, cwd, shell: true, stdio: 'inherit' });
process.exit(status ?? 1);
