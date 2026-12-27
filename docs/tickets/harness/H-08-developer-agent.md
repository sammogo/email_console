---
id: H-08
title: Create the Developer agent
group: C. Agents
depends_on: [H-06, H-10, H-12]
---
# H-08: Create the Developer agent

## Goal
Create an agent that builds one approved ticket at a time, including its unit tests.

## Permissions
| Can | Cannot |
|---|---|
| Change `src/` and its unit tests | Change tickets, gates, hooks or CI |
| Run builds, tests and `npm run verify` | Mark tickets done, push, deploy or send email |
| Request a new package | Add one without a stated reason |

## Tasks
1. Create `.claude/agents/developer.md` with its role, tools and working steps.
2. Define the steps: read the ticket and architecture, write a failing test, build, run `npm run verify`, then report.
3. Require a report with the changed files, the test for each acceptance criterion, the actual command results and any concerns.
4. When QA rejects work, pass it the ticket, the findings and the current code.
5. If the ticket is wrong or unclear, it must stop and report instead of changing the scope.

## Acceptance criteria
- [ ] It completes a small sample ticket and all gates pass.
- [ ] It changes nothing outside its permitted folders.
- [ ] It reports failing gates honestly.
- [ ] Given a contradictory ticket, it stops and explains the problem.

## How to verify
Run it on one valid and one contradictory sample ticket, then inspect the changes and rerun the gates separately.

## Out of scope
E2E tests and final approval, which belong to QA (H-09).
