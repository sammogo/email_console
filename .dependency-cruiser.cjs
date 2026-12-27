// Enforces the dependency rules described in ARCHITECTURE.md.
const services = '^(node_modules/)?(firebase|@firebase|react|react-dom|googleapis)(/|$)';

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      comment: 'Files must not depend on each other in a circle. Move the shared part out.',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'modules-stay-pure',
      comment:
        'Business logic may only use src/modules and src/shared. Define an interface in the module and implement it in src/adapters.',
      severity: 'error',
      from: { path: '^src/modules/', pathNot: '\\.test\\.tsx?$' },
      to: { path: '^src/', pathNot: '^src/(modules|shared)/' },
    },
    {
      name: 'shared-stands-alone',
      comment: 'src/shared must not depend on other parts of the app.',
      severity: 'error',
      from: { path: '^src/shared/' },
      to: { path: '^src/', pathNot: '^src/shared/' },
    },
    {
      name: 'no-services-in-logic',
      comment:
        'Business logic must not import Firebase, Google or React. Use src/adapters or src/app.',
      severity: 'error',
      from: { path: '^src/(modules|shared)/', pathNot: '\\.test\\.tsx?$' },
      to: { path: services },
    },
    {
      name: 'services-only-in-adapters',
      comment: 'Only src/adapters may talk to Firebase or Google.',
      severity: 'error',
      from: { path: '^src/', pathNot: '^src/adapters/' },
      to: { path: '(^|/)(firebase|@firebase|googleapis)(/|$)' },
    },
    {
      name: 'adapters-below-screens',
      comment: 'Adapters must not depend on screens or the worker.',
      severity: 'error',
      from: { path: '^src/adapters/' },
      to: { path: '^src/(app|unsubscribe|worker)/' },
    },
    {
      name: 'programs-are-separate',
      comment:
        'The admin panel, unsubscribe page and worker are separate programs. Share code through src/modules.',
      severity: 'error',
      from: { path: '^src/(app|unsubscribe|worker)/' },
      to: { path: '^src/(app|unsubscribe|worker)/', pathNot: '^src/$1/' },
    },
    {
      name: 'no-test-code-in-app',
      comment: 'The app must not import tests or the harness.',
      severity: 'error',
      from: { path: '^src/', pathNot: '\\.test\\.tsx?$' },
      to: { path: '(^(tests|harness)/)|(\\.test\\.tsx?$)' },
    },
    {
      name: 'not-to-unresolvable',
      comment: 'This import cannot be found. Check the path or install the package.',
      severity: 'error',
      from: {},
      to: { couldNotResolve: true },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'types', 'default'],
    },
  },
};
