# Harness tickets

These 16 tickets built the SDLC harness for Email Console. The evidence is in [harness-trial.md](../../harness-trial.md).

**Current status:** 13 tickets are done. Three are built but need something from the project owner:

| Ticket | Still needed |
|---|---|
| H-04 | Approval of [the requirements](../../product/requirements.md) |
| H-13 | A first real `/discover` and `/plan` with the project owner. Only its PO agent was tested |
| H-16 | Permission to push, then a test of CI on GitHub |

This page records the harness tickets. Product tickets (`EC-...`) are tracked with `npm run ticket -- list`.

## Tickets in build order

| Order | Ticket | Depends on |
|---|---|---|
| 1 | [H-01: Set up git and protect customer data](H-01-git-and-data-protection.md) | – |
| 2 | [H-02: Create the TypeScript project and folders](H-02-typescript-project.md) | H-01 |
| 3 | [H-03: Write the agent instructions and architecture guide](H-03-agent-instructions.md) | H-02 |
| 4 | [H-04: Write the product requirements](H-04-product-requirements.md) | H-02 |
| 5 | [H-05: Create the ticket template](H-05-ticket-template.md) | H-04 |
| 6 | [H-06: Create the ticket status tracker](H-06-status-tracker.md) | H-05 |
| 7 | [H-10: Create the main verify command](H-10-verify-command.md) | H-02, H-03 |
| 8 | [H-11: Set up E2E and security rules testing](H-11-e2e-testing.md) | H-10 |
| 9 | [H-12: Add anti-cheating checks and mutation testing](H-12-anti-cheating-checks.md) | H-10 |
| 10 | [H-07: Create the PO agent](H-07-po-agent.md) | H-05, H-06, H-10 |
| 11 | [H-08: Create the Developer agent](H-08-developer-agent.md) | H-06, H-10, H-12 |
| 12 | [H-09: Create the QA agent](H-09-qa-agent.md) | H-06, H-10, H-11, H-12 |
| 13 | [H-13: Create the discover and plan workflows](H-13-discover-and-plan.md) | H-04, H-05, H-06, H-07 |
| 14 | [H-15: Add safety hooks and permissions](H-15-safety-permissions.md) | H-06, H-07, H-08, H-09 |
| 15 | [H-14: Create the unattended build workflow](H-14-build-orchestrator.md) | H-06, H-08, H-09, H-11, H-12, H-15 |
| 16 | [H-16: Add CI and run the full harness trial](H-16-ci-and-full-trial.md) | H-01, H-13, H-14, H-15 |

## Definition of done
A ticket is done when:
1. Every acceptance criterion is met, with real test results as evidence.
2. All quality gates that exist at that point pass.
3. Related documents are up to date.
4. No customer data or secrets were used or committed.

Harness scripts written before H-10 must also reach 100% unit coverage once that gate exists.

## Who does what
- **Claude Code** builds the harness tickets.
- **The project owner** approves the tickets, the product requirements (H-04) and the push to GitHub (H-16), and decides where `clients.csv` is kept.
