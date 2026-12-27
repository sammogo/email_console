import { describe, expect, it } from 'vitest';
import { findPrivateData, formatProblems } from './private-data.ts';

const at = '@';
const check = (path: string, content = '', allowed: string[] = []) =>
  findPrivateData({ path, content }, allowed);

describe('findPrivateData', () => {
  it.each(['clients.csv', 'docs/list.XLSX', 'a/b.tsv', 'tests/other/a.csv'])(
    'blocks the data file %s',
    (path) => {
      expect(check(path)).toEqual([
        {
          path,
          line: 0,
          message: 'Data files are only allowed in tests/fixtures/, with made-up data.',
        },
      ]);
    },
  );

  it('allows made-up data in the fixtures folder', () => {
    expect(check('tests/fixtures/clients.csv', 'Ana,ana@example.com\nBo,bo@shop.test')).toEqual([]);
  });

  it('still checks the content of fixtures', () => {
    expect(check('tests/fixtures/clients.csv', `Ana,ana${at}gmail.com`)).toHaveLength(1);
  });

  it.each([
    '.env',
    '.env.local',
    'config/.env.production',
    '.clasprc.json',
    'client_secret_1.json',
    'my-service-account.json',
    'serviceAccountKey.json',
    'certs/site.pem',
    'site.key',
  ])('blocks the secret file %s', (path) => {
    expect(check(path)).toEqual([{ path, line: 0, message: 'This file type can hold secrets.' }]);
  });

  it.each(['.env.example', 'src/environment.ts', 'src/keyboard.ts', 'package.json'])(
    'allows the ordinary file %s',
    (path) => {
      expect(check(path)).toEqual([]);
    },
  );

  it.each([
    ['a private key', '-----BEGIN ' + 'PRIVATE KEY-----'],
    ['a private key', '-----BEGIN RSA ' + 'PRIVATE KEY-----'],
    ['a Google API key', 'AIza' + 'a'.repeat(35)],
    ['a Google OAuth client secret', 'GOCSPX-' + 'a'.repeat(24)],
    ['a Google refresh token', '1//0' + 'a'.repeat(40)],
    ['a GitHub token', 'ghp_' + 'a'.repeat(36)],
  ])('finds %s', (name, secret) => {
    expect(check('src/a.ts', `first line\nconst x = '${secret}';`)).toEqual([
      { path: 'src/a.ts', line: 2, message: `Contains ${name}.` },
    ]);
  });

  it('reports a real-looking address without printing it', () => {
    const [problem, ...rest] = check('docs/a.md', `Hello\nmary.smith${at}gmail.com`);
    expect(rest).toEqual([]);
    expect(problem).toEqual({
      path: 'docs/a.md',
      line: 2,
      message: 'Contains a real-looking email address. Use an example.com address.',
    });
  });

  it('is not fooled by a safe name inside a real domain', () => {
    expect(check('a.md', `x${at}notexample.com x${at}example.com.shop.ca`)).toHaveLength(2);
  });

  it('allows reviewed addresses, ignoring case', () => {
    expect(check('a.md', `Hello${at}Shop.ca`, [`hello${at}shop.CA`])).toEqual([]);
  });

  it('skips addresses, but not secrets, in the npm package list', () => {
    const content = `author${at}gmail.com\n${'ghp_' + 'a'.repeat(36)}`;
    expect(check('package-lock.json', content)).toEqual([
      { path: 'package-lock.json', line: 2, message: 'Contains a GitHub token.' },
    ]);
    expect(check('docs/package-lock.json', content)).toHaveLength(2);
  });

  it('ignores package versions', () => {
    expect(check('a.md', 'vitest@5.1.2 actions/checkout@v4')).toEqual([]);
  });
});

describe('formatProblems', () => {
  it('shows the line only when there is one', () => {
    expect(
      formatProblems([
        { path: 'a.csv', line: 0, message: 'No.' },
        { path: 'b.ts', line: 3, message: 'Bad.' },
      ]),
    ).toBe('  a.csv  No.\n  b.ts:3  Bad.');
  });
});
