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
   - Ticket is `in_progress`: switch to its branch and go to step 3 below. Give the Developer the last reason in `harness/tickets.json`, if there is one.
   - Ticket is `qa`: switch to its branch and go to step 5.
   - Only tickets or `harness/tickets.json` changed after an approval in this chat: commit them on `integration` and continue.
   - Other files changed but no ticket is active: stop and report. The work may belong to the project owner.

## For each ticket
1. **Choose.** Run `npm run ticket -- next`. If none is ready, try the blocked tickets again (see "Blocked tickets"). Go to "Finish" only when nothing is left to try.
2. **Start.** From `integration`, run `git switch -c ticket/<ID>`, then `npm run ticket -- start <ID>`.
3. **Develop.** Run `npm run role -- begin developer`. Start the `developer` agent with the ticket path and any exact failure output. Then run `npm run role -- end developer`.
4. **Check it yourself.** Run `npm run verify`. An agent's claim is not evidence.
   - Passed: run `npm run ticket -- submit <ID>`.
   - Failed, or files changed outside the role: record a failure (see below).
5. **Test.** Run `npm run role -- begin qa`. Start a **new** `qa` agent with only the ticket path and the list of changed files. Do not include the Developer's explanations. Then run `npm run role -- end qa`.
6. **Decide.** If QA reports `VERDICT: PASS`, run `npm run verify:full -- <ID>` yourself, because QA may have added tests.
   - Passed: run `npm run ticket -- pass <ID>`.
   - `VERDICT: FAIL`, a failing gate or files changed outside the role: record a failure.
7. **Save.** Run `git add -A`, `git commit -m "<ID>: <title>"`, `git switch integration`, then `git merge --no-ff ticket/<ID> -m "Merge <ID>"`. Go back to step 1.

## Several tickets at once
The project owner wants up to three tickets built at the same time, and allowed pushing `integration` and the `ticket/` branches to GitHub for this. Never push `main` or use force.
1. **Choose** approved tickets whose dependencies are all `done` and that change different parts of the app.
2. **Give each ticket its own copy** of the project: `git worktree add .claude/worktrees/<ID> -b ticket/<ID> integration`, then `npm ci` inside it. The main folder stays on `integration`, and nobody edits files there.
3. **Follow "For each ticket"** inside the copy. Every command and the `role` and `ticket` steps run there. Tell each agent the full path of its copy.
4. **Full check:** after `VERDICT: PASS`, commit, run `git push -u origin ticket/<ID>`, then `node harness/bin/github-check.ts <ID>` in the background. It replaces your own `verify:full`, because GitHub runs the same checks on exactly this code. Then run `ticket -- pass <ID>`.
5. **Merge** one ticket at a time. If another ticket was merged meanwhile, first run `git merge integration` in the copy, solve conflicts by keeping both changes, run `npm run verify`, and push again for a new full check when the merge changed code of this ticket.
6. **Push `integration`** after each merge. GitHub then runs all browser tests, which also shows whether tickets fit together. A failure there comes before new tickets.
7. Remove the copy with `git worktree remove .claude/worktrees/<ID>` when the ticket is merged.

Use short, plain commands. Nobody is there to answer a question.

## Browser tests
The project owner decided that each ticket runs only its own browser tests, to save time. Never ask an agent for `npm run verify:full` without a ticket ID, and never ask the Developer for it at all. The complete browser suite runs on GitHub after each push of `integration`, and once in "Finish".

## Recording a failure
Run `npm run ticket -- fail <ID> "<short, exact reason>"` and look at the new status.
- **`in_progress`:** go back to step 3 with the full findings.
- **`blocked`** (third failure): run `git add -A` and `git commit -m "<ID>: Blocked, unfinished"` on the ticket branch. Do not merge the code. Copy only the ticket's status, so that it is not started again: `git switch integration`, `git checkout ticket/<ID> -- harness/tickets.json`, `git commit -m "<ID>: Record as blocked"`. Then go to "Blocked tickets".

## Blocked tickets
The project owner decided that a blocker never waits for them. Solve it yourself, in the chat and in unattended runs:
1. **Find the cause.** Read all failure reasons in `harness/tickets.json` and compare the attempts. Look for what they have in common, not only the last fault.
2. **Choose a different approach**, not a smaller repair of the same one.
3. **Unblock** on `integration`: `npm run ticket -- unblock <ID> "<cause and new approach>"`, then commit `harness/tickets.json`.
4. **Bring the branch up to date.** Run `git switch ticket/<ID>`, `git checkout integration -- harness/tickets.json`, `git commit -m "<ID>: Continue with a new approach"`, then `git merge integration`.
5. Go to step 3 of "For each ticket" with a **new** `developer` agent. Give it the approach and every earlier finding.

Unblock the same ticket at most twice. After that, leave it blocked, build everything that does not depend on it, and explain it in the final report. Never stop the whole run for one ticket.

## Unclear or contradictory tickets
If a Developer or QA agent shows that the ticket itself is wrong, do not count more attempts and do not ask:
1. Record the failure, commit the unfinished work on the ticket branch, switch to `integration` and copy the ticket's status as described above.
2. Run `npm run role -- begin po` and give the `po` agent the finding. It corrects the ticket so that it fits the confirmed requirements, with its recommended answer listed as `Assumption: ...`. Then run `npm run role -- end po` and `npm run tickets:check`.
3. Read the change. It must not drop a requirement, weaken a test only to make it pass, or change a decision of the project owner.
4. Run `npm run ticket -- revise <ID> "<what was corrected>"` and commit. Update the branch as in step 4 above, run `npm run ticket -- start <ID>` and continue with step 3 of "For each ticket".
5. List the assumption in the final report.

If the answer would cost money, or change who gets an email or what happens to customer data, leave the ticket blocked and continue with the others.

## Never
Push anything except as described in "Several tickets at once", deploy, send email or approve new tickets without the project owner's own message, change the gates, skip QA, or work around the safety check. Unblocking and correcting approved tickets need no message.

## Finish
Run `npm run verify:full` once without a ticket ID, so that all browser tests run. If an older one fails, find the ticket that broke it and have a Developer fix it before you report.

Report briefly:
- **Done:** tickets with one line on what now works.
- **Blocked:** tickets that still fail after two new approaches, the reason, and what you recommend.
- **Assumptions:** corrections made to tickets during the build.
- **Checks:** the real result of the last `npm run verify:full`.
- **Next:** what the project owner should do, such as reviewing the `integration` branch.
