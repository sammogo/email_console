---
id: EC-027
title: Send each campaign email at most once
requirements: [REQ-013, REQ-014]
depends_on: [EC-017, EC-026]
critical: true
---
# EC-027: Send each campaign email at most once

## Goal
The cloud job sends the waiting emails of a campaign. A crash, retry or second run never sends the same email twice.

**Shows the owner:** nothing on screen yet. EC-031 shows the results.

## User story
As the owner, I want nobody to get the same announcement twice, so that customers stay happy.

## Acceptance criteria
- **AC-1** (unit): Given a running campaign with 3 waiting recipients, when the job runs, then each gets exactly one email, all are "sent" and the campaign is "finished".
- **AC-2** (unit): Given a waiting recipient, when the job sends to her, then she was saved as "sending" before the email was handed to Gmail.
- **AC-3** (unit): Given the job crashes right after Gmail accepted an email, when it runs again 11 minutes later and 10 more times after that, then that recipient is "uncertain" and gets no second email.
- **AC-4** (unit): Given two runs that read the same waiting recipient, when both try to send, then only the one that saved "sending" first sends an email.
- **AC-5** (unit): Given Gmail reports a temporary problem that means "not sent", when the job runs again, then it tries again, and after 3 attempts in total she is "failed".
- **AC-6** (unit): Given saving "sending" fails for any reason, when the job continues, then no email is sent to that recipient.
- **AC-7** (unit): Given any mix of results, when the campaign is finished, then sent, failed, uncertain and skipped add up to the total.

## Test plan
Unit tests with `FakeGmail`, `FakeClock` and a fake queue that can stop before and after every step.

### Notes for the developer
- Logic goes in `src/modules/sending/`. It works through one recipient at a time: save "sending", send, save the result.
- Update the recipient and the campaign's `counts` in one step, so that they always match.
- A recipient who has been "sending" for more than 10 minutes becomes "uncertain". A run can last at most 6 minutes, so a younger one may still be active.
- Two runs can belong to different Google accounts, whose script locks do not see each other (EC-043). AC-4 must therefore hold without the lock, through the check on the update time.
- Work on the oldest confirmed campaign first.

## Edge cases
- The email was sent, but saving the result fails: it becomes "uncertain" later.
- An email cannot be built (EC-017, AC-6): "failed", and the next recipient continues.
- There are no running campaigns, or two at once.
- A run ends in the middle of a campaign.

## Out of scope
Checking for unsubscribes (EC-028), limits (EC-029), the chosen account (EC-043) and sending uncertain emails again. Until these three tickets are done, this must not be used with real accounts.

## Open questions
None.
