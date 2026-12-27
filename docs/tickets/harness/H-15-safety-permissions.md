---
id: H-15
title: Add safety hooks and permissions
group: E. Orchestration
depends_on: [H-06, H-07, H-08, H-09]
---
# H-15: Add safety hooks and permissions

## Goal
Enforce the most important safety rules automatically instead of relying on instructions.

## Rules
| Rule | Protection |
|---|---|
| No access to client data or secrets | Permission rules, hook and file location |
| No push, deploy or real email | Permission rules, and no live credentials available |
| Agents stay in their own folders | Hook, plus a check of changed files |
| Agents cannot approve or unblock tickets | Hook on owner-only commands |
| Agents cannot weaken the gates | Protected `harness/`, `.claude/`, CI and test settings |

## Tasks
1. Add shared permissions in `.claude/settings.json`.
2. Add a `PreToolUse` hook that blocks forbidden actions and explains why.
3. After each agent finishes, compare the changed files with that agent's permitted folders. This catches changes made through shell commands.
4. Use an allowlist of commands for unattended runs. Anything else is denied.
5. Keep live Gmail, Firebase and Apps Script credentials out of the project.
6. Unit test the hook and folder rules with Windows and Linux paths.

## Acceptance criteria
- [ ] Reading a fake `clients.csv` through the file tool or a common shell command is blocked.
- [ ] `git push` and deploy commands are blocked for agents.
- [ ] PO changing `src/`, or QA changing app code, is detected and rejected.
- [ ] An agent cannot run the `approve` or `unblock` commands.
- [ ] Normal building and testing work without permission prompts.

## How to verify
Attempt every forbidden action with fake files and a fake remote repository.

## Known limit
Permission rules and hooks check commands, but a script could still open a file indirectly. **The strongest protection is to move `clients.csv` outside the project folder before any unattended run.** The project owner needs to approve or do this move.

## Out of scope
Security of the finished product, which has its own tickets.
