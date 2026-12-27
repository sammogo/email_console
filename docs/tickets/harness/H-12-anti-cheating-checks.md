---
id: H-12
title: Add anti-cheating checks and mutation testing
group: D. Quality gates
depends_on: [H-10]
---
# H-12: Add anti-cheating checks and mutation testing

## Goal
Make sure 100% coverage reflects useful tests, not shortcuts.

## Why
Coverage shows that code ran, not that a test would notice if it were wrong. Mutation testing makes small deliberate errors in the code and checks that tests fail.

## Tasks
1. Add `npm run check:integrity`, which rejects:
   - coverage-ignore comments;
   - skipped or focused tests (`.skip`, `.only`, `.todo`);
   - tests with no checks;
   - lowered thresholds or unapproved coverage exclusions;
   - unexplained TypeScript or lint suppressions.
2. Include it in `npm run verify`.
3. Set up Stryker mutation testing as `npm run test:mutation`.
4. Run it on critical code: sending, daily limits, duplicate prevention, consent and unsubscribe.
5. Start with a minimum score of 90% for critical code. Every surviving mutation must be fixed or explained.
6. Require project owner approval to change these limits.

## Acceptance criteria
- [ ] Each forbidden shortcut is caught by its own test.
- [ ] A sample with 100% coverage but weak checks fails mutation testing.
- [ ] The same sample passes after useful checks are added.
- [ ] Lowering the coverage limit makes `npm run verify` fail.

## How to verify
Use small good and bad samples kept separate from the app code.

## Limit
These checks reduce weak testing but cannot guarantee bug-free software. QA review is still needed.

## Out of scope
Running mutation tests on every file, which would be slow.
