---
id: EC-036
title: Rehearse a whole campaign with the built cloud job
requirements: [REQ-013, REQ-014, REQ-016, REQ-021, REQ-022, REQ-026, REQ-027, REQ-028]
depends_on: [EC-030, EC-032, EC-043, EC-044, EC-045]
critical: true
---
# EC-036: Rehearse a whole campaign with the built cloud job

## Goal
All parts work together, from the CSV file to the last email, using the file that will really run in the cloud.

**Shows the owner:** proof that a full campaign works before a real account is used.

## User story
As the owner, I want a full rehearsal without real emails, so that the first real campaign has no surprises.

## Acceptance criteria
- **AC-1** (e2e): Given an imported file with 5 customers, of whom 1 is unsubscribed and 1 is marked as bounced, when the owner confirms a campaign with a picture to everyone and the built job runs, then exactly the other 3 get one email with their own name and the picture.
- **AC-2** (e2e): Given a daily limit of 2 and 5 recipients, when the job runs on a timer for 3 simulated days, then 2, 2 and 1 emails are sent and the panel shows "Finished".
- **AC-3** (e2e): Given a sent email, when its unsubscribe link is opened and confirmed in a browser without a sign-in, then the next campaign skips that customer as "Unsubscribed".
- **AC-4** (e2e): Given the job crashes after an email was sent, when it runs again, then the panel shows 1 uncertain and the mailbox holds no second email for that customer.
- **AC-5** (e2e): Given two copies of the job with different accounts, when the owner switches the chosen account in the middle of a campaign, then each recipient has exactly one email, and each email came from the account that was chosen at that moment.
- **AC-6** (unit): Given a campaign to 1,413 customers at 100 emails a day, when the busiest simulated day is counted, then the job uses at most 5,000 reads and 5,000 writes.
- **AC-7** (e2e): Given the whole rehearsal, when the job's log is read, then it contains no customer name or address.
- **AC-8** (e2e): Given a customer who was sent an email, when the owner deletes her and the job runs, then no campaign record in the database contains her name or address.

## Test plan
Browser tests with the local emulators, the built `dist/worker/Code.js` and `harness/lib/worker-simulator.ts`. The mailbox is a fake.

### Notes for the developer
Most of this ticket is tests, which QA writes in `tests/`. The developer adds the count in AC-6 and fixes problems that the rehearsal finds. If the job needs a changed clock, pass it in as a global of the simulator, not as a setting in the real job.

## Edge cases
- The panel is closed during all simulated days.
- The worker file must be built again before the test, so that an old one is not tested.

## Out of scope
Real accounts (EC-038 and EC-039).

## Open questions
None.
