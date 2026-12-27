---
id: H-16
title: Add CI and run the full harness trial
group: F. CI and proof
depends_on: [H-01, H-13, H-14, H-15]
---
# H-16: Add CI and run the full harness trial

## Goal
Prove that the harness completes good work and blocks bad work.

## Part 1: Local trial
1. Take one small sample feature through `/discover`, `/plan`, approval and `/build`.
2. In a temporary copy, plant these problems one at a time:

| Planted problem | Must be caught by |
|---|---|
| Type error | Types |
| Forbidden dependency | Architecture |
| Untested branch | Coverage |
| Coverage-ignore comment | Integrity check |
| Test with weak checks | Mutation testing |
| Broken user flow | E2E |
| Open database access | Security rules tests |
| Missed acceptance criterion | QA agent |
| Fake private key | Private data check |

3. Save the results in `docs/harness-trial.md`, including anything that was missed.
4. Remove the sample feature.

## Part 2: GitHub Actions
1. Create a workflow that runs `npm ci` and all gates on pull requests and `main`.
2. Use read-only permissions, pinned action versions and no live secrets.
3. Add dependency and secret scanning that is free for this repository.
4. Check whether the repository is public or private, because free usage differs.
5. After the project owner approves, push and open a test pull request.
6. Require passing checks before merging, if the GitHub plan supports it.

## Acceptance criteria
- [ ] The good sample reaches `done` without help after approval.
- [ ] Every planted problem is caught by the expected check.
- [ ] The trial report includes real results and known gaps.
- [ ] CI passes on good code and fails on a broken test pull request.
- [ ] No customer data or secrets are in the pushed history.

## How to verify
The project owner reviews the trial report and both CI results.

## Needs project owner approval
Pushing to GitHub and changing repository settings.

## Out of scope
Deploying the app. When this ticket is done, the harness is ready for product work.
