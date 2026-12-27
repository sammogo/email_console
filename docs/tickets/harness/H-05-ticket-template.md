---
id: H-05
title: Create the ticket template
group: B. Requirements and tickets
depends_on: [H-04]
---
# H-05: Create the ticket template

## Goal
Give all product tickets one format that people can read and scripts can check.

## Tasks
1. Create `docs/tickets/_template.md` with this header: `id`, `title`, `requirements`, `depends_on`, `critical`.
2. Include these sections: Goal, User story, Acceptance criteria, Test plan, Edge cases, Out of scope and Open questions.
3. Number the acceptance criteria (`AC-1`, `AC-2`) and write them as Given / When / Then.
4. Require each criterion to name its test type: unit, E2E or security rules.
5. Use `EC-001-short-name.md` for product tickets. `H-xx` stays reserved for the harness.
6. Build `npm run tickets:check`, which rejects missing sections, duplicate IDs, unknown requirements, missing dependencies and circular dependencies.
7. Include one complete example.

## Acceptance criteria
- [ ] The example passes `npm run tickets:check`.
- [ ] A ticket without acceptance criteria is rejected with a clear message.
- [ ] Duplicate IDs and circular dependencies are rejected.
- [ ] `critical: true` marks work needing mutation tests, such as sending, consent and unsubscribe.

## How to verify
Unit test the checker with one valid ticket and one invalid ticket for each rule.

## Out of scope
Ticket progress (H-06). Status is kept in the tracker, not in ticket files.
