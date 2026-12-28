---
id: EC-029
title: Respect the daily limit and continue the next day
requirements: [REQ-013, REQ-021]
depends_on: [EC-022, EC-027]
critical: true
---
# EC-029: Respect the daily limit and continue the next day

## Goal
The job never sends more than the daily limit and continues by itself until the campaign is finished.

**Shows the owner:** nothing on screen yet. EC-031 shows when sending continues.

## User story
As the owner, I want large campaigns spread over several days, so that Google does not block my account.

## Acceptance criteria
- **AC-1** (unit): Given a limit of 100 and 250 recipients, when the job runs every 10 minutes for 3 days, then no period of 24 hours has more than 100 emails and all 250 are sent once.
- **AC-2** (unit): Given 100 emails in the last 24 hours, when the job runs after 23 hours 59 minutes and after 24 hours since the first of them, then it sends nothing the first time and continues the second time.
- **AC-3** (unit): Given a crash after an email was sent, when the emails of the last 24 hours are counted, then that email is included.
- **AC-4** (unit): Given the limit is 100 but Gmail reports only 20 emails left, when the job runs, then it sends at most 20.
- **AC-5** (unit): Given Gmail reports that the limit is reached, when the job stops, then that recipient is "waiting", no attempt is counted for her and later runs continue.
- **AC-6** (unit): Given a run that started 4 minutes and 30 seconds ago, when the next recipient's turn comes, then the run ends without starting another email.
- **AC-7** (unit): Given an empty queue, when the job runs, then it reads at most 8 documents.

## Test plan
Unit tests with `FakeClock`, `FakeGmail` and `runOnTimer` from `harness/lib/worker-simulator.ts`, or an equal helper inside `src/`.

### Notes for the developer
- Save the times of the emails of the last 24 hours in `worker/state`, in the same step that saves "sending" (EC-027). Every attempt counts toward the daily limit, even if it fails. This is separate from the 3 attempts per recipient in EC-027, AC-5.
- Update `worker/state` only if nobody changed it since it was read. Otherwise two copies of the job could both use the last free place. There is one state for all sending accounts (EC-043).
- If the state is missing or damaged while campaigns exist, count the emails from the last 24 hours again, or send nothing.
- The timer runs every 10 minutes. A free account may run timers for 90 minutes a day in total, so an empty run should take only a few seconds. A day with 400 emails needs about 5,000 reads and 2,000 writes.
- `worker` is closed to every browser. Add a rules test.

## Edge cases
- The limit is lowered below the number already sent today.
- Two campaigns, test emails and campaign emails share one limit.
- Firestore's free limit is reached: the run ends before sending, and later runs continue.

## Out of scope
Choosing between sending accounts (EC-043).

## Open questions
- Q5 (not blocking): the limit is a setting, so a different answer needs no new code.
