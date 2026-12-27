# 2. A harness inside the repository

**Status:** accepted by the project owner.

## Decision
Use short instructions, Claude Code agents and skills, scripted quality gates and a ticket tracker, all stored in this repository. Do not build a separate orchestration program.

## Why
- Scripts are more reliable than instructions for rules without exceptions.
- Separate Developer and QA roles avoid relying on an agent's opinion of its own work.
- Progress is saved in files, so any new session can continue.

## Rejected
| Option | Reason |
|---|---|
| Spec Kit | Good workflow, but adds Python and PowerShell 7 |
| BMAD | Too heavy for a small project |
| Custom engine | A second product to maintain |

## Consequences
- 100% coverage is backed by mutation tests on critical code, because coverage alone does not prove that tests are useful.
- The project owner approves tickets, gate changes, pushes, deployments and real sends.
- Remove parts of the harness that stop being useful.
