// Downloads a free, portable Java into .tools/ for the Firebase emulators.
// Nothing is installed on the computer itself.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';

const TARGET = '.tools/jre';
if (existsSync(TARGET)) {
  console.log(`Java is already in ${TARGET}.`);
  process.exit(0);
}
const systems: Partial<Record<NodeJS.Platform, string>> = { win32: 'windows', darwin: 'mac' };
const query = new URLSearchParams({
  architecture: process.arch === 'arm64' ? 'aarch64' : 'x64',
  image_type: 'jre',
  os: systems[process.platform] ?? 'linux',
  vendor: 'eclipse',
});
const list = await fetch(`https://api.adoptium.net/v3/assets/latest/25/hotspot?${query}`);
const [release] = (await list.json()) as {
  binary: { package: { link: string; checksum: string } };
}[];
if (!release) throw new Error('No Java download was found for this computer.');

const { link, checksum } = release.binary.package;
const file = Buffer.from(await (await fetch(link)).arrayBuffer());
if (createHash('sha256').update(file).digest('hex') !== checksum) {
  throw new Error('The Java download is damaged. Try again.');
}
mkdirSync(TARGET, { recursive: true });
const archive = '.tools/java-download';
writeFileSync(archive, file);
// Windows has its own tar, which can also open zip files.
const tar = process.platform === 'win32' ? 'C:\\Windows\\System32\\tar.exe' : 'tar';
const { status } = spawnSync(tar, ['-xf', archive, '-C', TARGET, '--strip-components=1'], {
  stdio: 'inherit',
});
rmSync(archive);
if (status !== 0) throw new Error('The Java download could not be unpacked.');
console.log(`Java is ready in ${TARGET}.`);
