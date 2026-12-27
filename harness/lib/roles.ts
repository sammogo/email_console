/** Which files each agent may change. */

export const ROLES = ['po', 'developer', 'qa', 'orchestrator'] as const;
export type Role = (typeof ROLES)[number];

const TEST_FILE = /^src\/.*\.test\.tsx?$/;

const MAY_CHANGE: Record<Role, (path: string) => boolean> = {
  po: (path) => /^docs\/(product\/|tickets\/EC-)[^/]+\.md$/.test(path),
  developer: (path) =>
    path.startsWith('src/') ||
    path.startsWith('tests/rules/') ||
    ['package.json', 'package-lock.json', 'firestore.rules'].includes(path),
  qa: (path) => TEST_FILE.test(path) || path.startsWith('tests/'),
  orchestrator: () => false,
};

export function isRole(value: unknown): value is Role {
  return ROLES.includes(value as Role);
}

export function mayChange(role: Role, path: string): boolean {
  return MAY_CHANGE[role](path);
}

export type Snapshot = Readonly<Record<string, string>>;

/** Lists files that changed, appeared or disappeared outside the role's folders. */
export function findOutsideChanges(role: Role, before: Snapshot, after: Snapshot): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((path) => before[path] !== after[path] && !mayChange(role, path))
    .sort();
}
