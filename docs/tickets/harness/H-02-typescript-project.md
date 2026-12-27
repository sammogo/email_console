---
id: H-02
title: Create the TypeScript project and folders
group: A. Foundation
depends_on: [H-01]
---
# H-02: Create the TypeScript project and folders

## Goal
Create a minimal project that builds and runs, ready for the quality gates.

## Tasks
1. Create `package.json` with Node 24 in `engines`, ES modules and a committed lockfile.
2. Install TypeScript, React, Vite and Vitest with pinned versions.
3. Configure TypeScript in strict mode, including `noUncheckedIndexedAccess`.
4. Create this layout:

```text
src/
  app/            admin screens
  unsubscribe/    public unsubscribe page
  worker/         Google Apps Script cloud job
  modules/        contacts, groups, templates, campaigns, sending, suppression
  adapters/       Gmail and Firestore connections, plus fakes
  shared/         small shared helpers
tests/            e2e, security rules, made-up fixtures
harness/          checks and ticket tracker
docs/             product, tickets, decisions
```

5. Add one small sample function with a unit test. Do not add product features.
6. Provide separate builds for the web app and the worker. The worker build must be one file that Apps Script can run.

## Acceptance criteria
- [ ] `npm ci` succeeds from a clean copy.
- [ ] `npm run build` creates the web and worker outputs.
- [ ] `npm run dev` shows a placeholder page.
- [ ] `npm test` runs the sample test.
- [ ] A deliberate type error makes `npm run typecheck` fail.

## How to verify
Run every command from a clean clone and record the results.

## Out of scope
Coverage and lint gates (H-10), Firebase setup (H-11), and deployment to Apps Script.
