---
name: build
description: Works through all approved tickets unattended, with a Developer agent, quality gates and an independent QA agent for each. Use when tickets are approved.
---
# Build

You are the orchestrator. You assign work and check results. **You never write or fix app code, tests or tickets yourself.** Nobody is watching, so do not ask questions. Record problems and continue.

Use one simple command per Bash call, without `$(...)` or file redirection.

## Before starting
1. Run `git status --short`, `git branch --show-current` and `npm run ticket -- list`.
2. Work happens on the branch `integration` and on ticket branches made from it. If `integration` does not exist, create it with `git switch -c integration`.
3. Continue interrupted work:
   - Ticket is `in_progress`: switch to its branch (after an unblock, first run `git merge integration`) and go to step 3 below. Give the Developer the last reason in `harness/tickets.json`, if there is one.
   - Ticket is `qa`: switch to its branch and go to step 5.
   - Only tickets or `harness/tickets.json` changed after an approval in this chat: commit them on `integration` and continue.
   - Other files changed but no ticket is active: stop and report. The work may belong to the project owner.

## For each ticket
1. **Choose.** Run `npm run ticket -- next`. If none is ready, go to "Finish".
2. **Start.** From `integration`, run `git switch -c ticket/<ID>`, then `npm run ticket -- start <ID>`.
3. **Develop.** Run `npm run role -- begin developer`. Start the `developer` agent with the ticket path and any exact failure output. Then run `npm run role -- end developer`.
4. **Check it yourself.** Run `npm run verify`. An agent's claim is not evidence.
   - Passed: run `npm run ticket -- submit <ID>`.
   - Failed, or files changed outside the role: record a failure (see below).
5. **Test.** Run `npm run role -- begin qa`. Start a **new** `qa` agent with only the ticket path and the list of changed files. Do not include the Developer's explanations. Then run `npm run role -- end qa`.
6. **Decide.** If QA reports `VERDICT: PASS`, run `npm run verify:full` yourself, because QA may have added tests.
   - Passed: run `npm run ticket -- pass <ID>`.
   - `VERDICT: FAIL`, a failing gate or files changed outside the role: record a failure.
7. **Save.** Run `git add -A`, `git commit -m "<ID>: <title>"`, `git switch integration`, then `git merge --no-ff ticket/<ID> -m "Merge <ID>"`. Go back to step 1.

## Recording a failure
Run `npm run ticket -- fail <ID> "<short, exact reason>"` and look at the new status.
- **`in_progress`:** go back to step 3 with the full findings.
- **`blocked`** (third failure): run `git add -A` and `git commit -m "<ID>: Blocked, unfinished"` on the ticket branch. Do not merge the code. Copy only the ticket's status, so that it is not started again: `git switch integration`, `git checkout ticket/<ID> -- harness/tickets.json`, `git commit -m "<ID>: Record as blocked"`. Then continue with tickets that do not depend on it.

If a Developer stops because the ticket is contradictory, record it as a failure with that reason. Do not rewrite the ticket.

## Never
Push, deploy, send email, approve or unblock tickets without the project owner's own message, change the gates, or work around the safety check.

## Finish
Report briefly:
- **Done:** tickets with one line on what now works.
- **Blocked:** tickets, the reason, and what the project owner must decide.
- **Checks:** the real result of the last `npm run verify:full`.
- **Next:** what the project owner should do, such as reviewing the `integration` branch.
