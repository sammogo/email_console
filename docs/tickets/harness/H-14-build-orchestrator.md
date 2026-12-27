---
id: H-14
title: Create the unattended build workflow
group: E. Orchestration
depends_on: [H-06, H-08, H-09, H-11, H-12, H-15]
---
# H-14: Create the unattended build workflow

## Goal
Build and test approved tickets one after another without supervision.

## Workflow

```text
next approved ticket → Developer → quality gates → QA → commit → next
                           ↑             │          │
                           └──── fail ───┴──────────┘
                           third failure → blocked, ask the owner
```

## Tasks
1. Create `.claude/skills/build/SKILL.md` as the orchestrator. It assigns work but does not write app code.
2. Give each ticket its own local git branch and work on one ticket at a time.
3. Have the orchestrator run the gates itself instead of trusting an agent's report.
4. Send exact failures back to the Developer. Both gate and QA failures count toward the limit of three.
5. After QA adds tests, run all gates again before accepting the ticket.
6. When a ticket is done, commit it and merge it into a local integration branch. Never push.
7. When a ticket is blocked, continue only with tickets that do not depend on it.
8. On restart, check the tracker and git state before continuing.
9. Document an unattended start command with limited permissions and a spending limit. Confirm the exact options against the installed Claude Code version.
10. End with a short report: finished, blocked, test results and questions.

## Acceptance criteria
- [ ] Two sample tickets finish in dependency order without help.
- [ ] A failing ticket stops after three attempts, and unrelated work continues.
- [ ] Stopping the run halfway loses no finished work and repeats no completed ticket.
- [ ] A false "all tests pass" report from an agent is caught.
- [ ] Unapproved tickets are never built.
- [ ] The run stops at its spending limit.

## How to verify
Run sample tickets that cover success, repeated failure and interruption.

## Out of scope
Building several tickets at once, pushing, deploying and sending real email.
