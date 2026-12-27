---
id: H-06
title: Create the ticket status tracker
group: B. Requirements and tickets
depends_on: [H-05]
---
# H-06: Create the ticket status tracker

## Goal
Record progress reliably so that work can resume after an interruption and no step is skipped.

## Allowed status changes

```text
draft → approved → in_progress → qa → done
                       ↑          │
                       └─ failed ─┘
in_progress or qa → blocked → in_progress
```

| Change | Who or what allows it |
|---|---|
| draft → approved | Project owner only |
| approved → in_progress | All dependencies are done |
| in_progress → qa | Quality gates passed for the current code |
| qa → done | QA approved the same code version |
| third failure → blocked | Automatic |
| blocked → in_progress | Project owner only |

## Tasks
1. Store status, failure count, evidence and history in `harness/tickets.json`.
2. Create `npm run ticket` commands: `list`, `next`, `approve`, `start`, `submit`, `pass`, `fail` and `unblock`.
3. Save a fingerprint of the code with each gate result. If the code changes, the result is no longer valid.
4. Save a fingerprint of each approved ticket. If the ticket is edited, it returns to draft.
5. Write the file safely so that a crash cannot leave it half-written.

## Acceptance criteria
- [ ] Moving directly from `approved` to `done` is rejected.
- [ ] Old gate results are rejected after a code change.
- [ ] Editing an approved ticket requires new approval.
- [ ] The third failure sets the ticket to `blocked`.
- [ ] `next` returns only an approved ticket whose dependencies are done.
- [ ] A new session can continue from the saved state.

## How to verify
Unit test every allowed and forbidden change, plus an interrupted write.

## Out of scope
Preventing agents from running owner-only commands (H-15).
