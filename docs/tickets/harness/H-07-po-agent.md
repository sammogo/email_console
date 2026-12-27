---
id: H-07
title: Create the PO agent
group: C. Agents
depends_on: [H-05, H-06, H-10]
---
# H-07: Create the PO agent

## Goal
Create an agent that turns approved requirements into small, clear and testable tickets.

## Permissions
| Can | Cannot |
|---|---|
| Read the project's docs and code | Change code, tests or harness files |
| Write in `docs/product/` and `docs/tickets/` | Approve its own tickets |

## Tasks
1. Create `.claude/agents/po.md` with its role, limited tools and output format.
2. Tell it to split work so that one ticket delivers one result that can be tested alone.
3. Require links to requirement IDs, edge cases and a test plan.
4. When information is missing, have it return a list of questions. Subagents cannot ask the project owner directly, so the orchestrator asks (H-13).
5. Limit its file changes to its two folders, using the role check from H-15.

## Acceptance criteria
- [ ] Given a sample requirement, it writes tickets that pass `npm run tickets:check`.
- [ ] Given an unclear requirement, it returns questions instead of guessing.
- [ ] Every must-have requirement in the sample is covered by a ticket.
- [ ] An attempt to edit `src/` is blocked (tested once H-15 is complete).

## How to verify
Run it on one clear and one deliberately unclear sample requirement.

## Out of scope
Writing the real product tickets.
