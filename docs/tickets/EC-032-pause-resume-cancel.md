---
id: EC-032
title: Pause, resume and cancel a campaign
requirements: [REQ-015]
depends_on: [EC-031]
critical: true
---
# EC-032: Pause, resume and cancel a campaign

## Goal
The owner can stop a campaign at any moment and continue it later.

**Shows the owner:** "Pause", "Resume" and "Cancel" on the progress page.

## User story
As the owner, I want to stop sending when I notice a mistake, so that fewer customers get a wrong email.

## Acceptance criteria
- **AC-1** (unit): Given a campaign with waiting recipients, when it is paused while the job runs, then no further email starts after the one being sent.
- **AC-2** (unit): Given a paused campaign with 4 of 10 sent, when it is resumed and the job runs, then the other 6 get one email each and the first 4 get none.
- **AC-3** (unit): Given a cancelled campaign, when the job runs on the following days, then it sends nothing for it.
- **AC-4** (rules): Given a cancelled or finished campaign, when an approved account tries to set it to running or paused, then the write is denied.
- **AC-5** (e2e): Given a running campaign, when the owner presses "Pause" and then "Resume", then the page shows "Paused" and then "Sending".
- **AC-6** (e2e): Given a running campaign with 6 remaining, when she presses "Cancel", then a confirmation says that 6 customers will not get it and that this cannot be undone.
- **AC-7** (unit): Given one paused and one running campaign, when the job runs, then only the running one continues.

## Test plan
Unit tests that change the status between any two steps. Rules tests for every status change. Browser tests for the buttons.

### Notes for the developer
Allowed changes: `running` ↔ `paused`, and `running` or `paused` → `cancelled`. The job reads the status together with the checks in EC-028, right before each email. Remember the recipient being sent in `worker/state`, so that one left behind in a paused or cancelled campaign is found without searching all campaigns.

## Edge cases
- The last email is sent while she presses "Pause": show "Finished".
- Two devices press different buttons at the same time.
- A crash happened before the pause or cancellation: the recipient still changes from "sending" to "uncertain".

## Out of scope
Changing the email or recipients of a paused campaign. She cancels it and creates a new one.

## Open questions
None.
