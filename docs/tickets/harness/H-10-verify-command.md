---
id: H-10
title: Create the main verify command
group: D. Quality gates
depends_on: [H-02, H-03]
---
# H-10: Create the main verify command

## Goal
Provide one command, `npm run verify`, that gives a clear pass or fail.

## Checks, fastest first
| Check | Purpose |
|---|---|
| Format and lint | Consistent code and common mistakes |
| Types | TypeScript errors |
| Architecture | Forbidden dependencies from `ARCHITECTURE.md` |
| Unit tests | Correct behavior |
| Coverage | 100% lines, branches, functions and statements **in every file** |
| Build | Web app and worker both build |

## Tasks
1. Configure each check with its own command, then combine them in `npm run verify`.
2. Set the Vitest coverage `include` option to all files in `src/`. By default, files that no test uses are left out.
3. Turn on the 100% threshold for each file, not just the overall average.
4. Apply the same coverage rule to the scripts in `harness/`.
5. Exclude only files with no logic, such as type declarations. List each exclusion with its reason.
6. Make error messages explain how to fix the problem.
7. Save a result summary with the code fingerprint used by H-06.

## Acceptance criteria
- [ ] The clean project passes.
- [ ] A new `src/` file without tests fails.
- [ ] One untested branch fails, even when all lines are covered.
- [ ] A business module importing Gmail or Firebase directly fails.
- [ ] Type, lint, test and build errors each fail the command.
- [ ] It works on Windows and Linux.

## How to verify
Introduce each failure separately in a temporary copy and confirm that the right check catches it. Linux can be tested with Docker.

## Out of scope
E2E tests (H-11) and weak-test detection (H-12).
