import { describe, expect, it } from 'vitest';
import { repositoryOf, resultOf, type GithubRun } from './github-result.ts';

const RUN: GithubRun = {
  path: '.github/workflows/ci.yml',
  event: 'push',
  head_branch: 'ticket/EC-019',
  head_sha: 'abc',
  status: 'completed',
  conclusion: 'success',
  html_url: 'https://github.com/x/y/actions/runs/1',
};
const result = (...runs: GithubRun[]) => resultOf(runs, 'abc', 'ticket/EC-019');

describe('resultOf', () => {
  it('accepts a finished, successful run', () => {
    expect(result(RUN)).toEqual({ status: 'passed', url: RUN.html_url });
  });

  it.each(['failure', 'cancelled', 'timed_out', 'skipped', null])(
    'treats the conclusion %s as a failure',
    (conclusion) => {
      expect(result({ ...RUN, conclusion })).toEqual({ status: 'failed', url: RUN.html_url });
    },
  );

  it('waits while the check has not started or finished', () => {
    expect(result()).toEqual({ status: 'waiting' });
    expect(result({ ...RUN, status: 'in_progress', conclusion: null })).toEqual({
      status: 'waiting',
    });
  });

  it.each([
    { head_sha: 'other' },
    { head_branch: 'integration' },
    { event: 'pull_request' },
    { path: '.github/workflows/other.yml' },
  ])('ignores a run with %j', (difference) => {
    expect(result({ ...RUN, ...difference })).toEqual({ status: 'waiting' });
  });

  it('uses the newest run', () => {
    expect(result({ ...RUN, conclusion: 'failure' }, RUN).status).toBe('failed');
  });
});

describe('repositoryOf', () => {
  it.each([
    'https://github.com/some-one/my_app.git',
    'https://github.com/some-one/my_app\n',
    'github.com:some-one/my_app.git',
  ])('reads %j', (address) => {
    expect(repositoryOf(address)).toBe('some-one/my_app');
  });

  it('refuses another address', () => {
    expect(() => repositoryOf('https://example.com/a/b.git')).toThrow(
      'The remote "origin" is not a GitHub repository.',
    );
  });
});
