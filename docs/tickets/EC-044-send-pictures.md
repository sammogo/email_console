---
id: EC-044
title: Freeze a campaign's pictures and send them
requirements: [REQ-007, REQ-021, REQ-027]
depends_on: [EC-024, EC-027, EC-029, EC-041]
critical: true
---
# EC-044: Freeze a campaign's pictures and send them

## Goal
A confirmed campaign keeps its own pictures, and every customer receives them inside the email.

**Shows the owner:** the pictures arrive exactly as in the review.

## User story
As the owner, I want customers to see the pictures I approved, so that the email looks as planned.

## Acceptance criteria
- **AC-1** (unit): Given a confirmed campaign with 2 pictures, when the template's pictures are changed or the template is deleted, then the campaign's pictures are unchanged.
- **AC-2** (unit): Given copying the pictures stops halfway, when the cloud job runs, then nothing is sent, and confirming again saves exactly the pictures of the new review.
- **AC-3** (rules): Given a campaign that is no longer a draft or being prepared, when an approved account tries to add, change or delete its pictures, then the write is denied.
- **AC-4** (unit): Given 3 waiting recipients and 2 pictures, when the job sends in one run, then each picture is read once and all 3 emails carry both.
- **AC-5** (unit): Given an empty queue or a daily limit that is already reached, when the job runs, then no picture is read.
- **AC-6** (unit): Given a picture cannot be read, when the job runs, then no email is sent for that campaign, its recipients stay "waiting", and the progress page names the problem.
- **AC-7** (e2e): Given a campaign with one picture, when the built job runs against the local Firestore, then the email in the fake mailbox carries the same picture bytes as the template.

## Test plan
Unit tests that stop after any step and count reads. Rules tests. One test with the built job.

### Notes for the developer
- Copy to `campaigns/{id}/pictures/{1..3}` during `preparing` (EC-024), before `running` is set, with the same checks in the rules as in EC-040.
- The job turns the stored bytes into `inlineImages` for `MailApp`. Read the pictures only when an email is really about to be sent.
- The problem in AC-6 is saved as a short reason on the campaign.

## Edge cases
- The old pictures of a stopped attempt are removed when she confirms again.
- Two campaigns with different pictures in one run.
- The history shows an old campaign with its own pictures (EC-033).

## Out of scope
Pictures in test emails (EC-030) and automatic removal of old sent emails from Gmail.

## Open questions
None.
