/** Reads what GitHub says about the full check of one commit. */
export interface GithubRun {
  path: string;
  event: string;
  head_branch: string;
  head_sha: string;
  status: string;
  conclusion: string | null;
  html_url: string;
}

export type GithubResult =
  { status: 'waiting' } | { status: 'passed'; url: string } | { status: 'failed'; url: string };

/** GitHub lists the newest run first. Only a run of exactly this commit and branch counts. */
export function resultOf(runs: readonly GithubRun[], commit: string, branch: string): GithubResult {
  const run = runs.find(
    ({ path, event, head_branch, head_sha }) =>
      path === '.github/workflows/ci.yml' &&
      event === 'push' &&
      head_branch === branch &&
      head_sha === commit,
  );
  if (run?.status !== 'completed') return { status: 'waiting' };
  return { status: run.conclusion === 'success' ? 'passed' : 'failed', url: run.html_url };
}

/** Finds "owner/name" in the address of a GitHub repository. */
export function repositoryOf(address: string): string {
  const name = /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(address.trim())?.[1];
  if (!name) throw new Error('The remote "origin" is not a GitHub repository.');
  return name;
}
