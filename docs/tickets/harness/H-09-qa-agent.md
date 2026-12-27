---
id: H-09
title: Create the QA agent
group: C. Agents
depends_on: [H-06, H-10, H-11, H-12]
---
# H-09: Create the QA agent

## Goal
Create an independent agent that tries to prove the work is wrong before accepting it.

## Permissions
| Can | Cannot |
|---|---|
| Add unit tests, E2E tests and test data | Change app code, tickets or gates |
| Run all checks and use the test app | Accept work without evidence |

## Tasks
1. Create `.claude/agents/qa.md` with its role, tools and pass/fail rules.
2. Start it with a fresh context: the ticket and code, without the Developer's explanation of why it works.
3. Have it check that:
   - each acceptance criterion has a meaningful test;
   - unit coverage is 100%;
   - E2E tests cover the user flows;
   - edge cases work, such as duplicates, missing names, unsubscribes and retries;
   - mutation tests pass for critical tickets.
4. Require a structured result: pass or fail, evidence for each criterion, and steps to reproduce each problem.
5. Limit rejection to missed criteria, bugs, security problems and weak tests, not personal style.

## Acceptance criteria
- [ ] It passes a correct sample.
- [ ] It rejects a sample with 100% coverage but no useful test checks.
- [ ] It rejects a sample with a planted bug and explains how to reproduce it.
- [ ] It does not fix app code itself.
- [ ] Every pass includes real command results.

## How to verify
Run it three times on each of the three samples, because AI reviews can vary. Any missed bug must be recorded and its instructions improved.

## Out of scope
Testing with real clients, Gmail or Firebase.
