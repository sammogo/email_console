---
id: EC-022
title: Set the daily limit and estimate the finish date
requirements: [REQ-012, REQ-013, REQ-021]
depends_on: [EC-003]
critical: true
---
# EC-022: Set the daily limit and estimate the finish date

## Goal
The daily limit is one setting with a safe default, and the app can say when a campaign will be finished.

**Shows the owner:** "Emails per day: 100" in Settings, with an example of how long a campaign takes.

## User story
As the owner, I want to know how long sending takes, so that I can plan my announcements.

## Acceptance criteria
- **AC-1** (unit): Given no saved limit, or a damaged one, when the limit is read, then it is 100.
- **AC-2** (unit): Given 0, -5, 2.5, 401 or a text, when the owner saves it as the limit, then it is refused, while 1 and 400 are accepted.
- **AC-3** (rules): Given an approved account, when it saves a daily limit that is not a whole number from 1 to 400, then the write is denied.
- **AC-4** (e2e): Given the limit 100, when the owner changes it to 150, then a warning says that only 100 a day is documented for free Gmail and that Google may stop sending earlier.
- **AC-5** (unit): Given a limit of 100 and a start on January 5, 2026, when the finish date is estimated for 100, 101 and 1,413 emails, then it is January 5, January 6 and January 19.
- **AC-6** (unit): Given another running campaign with 250 emails left and a limit of 100, when the finish date is estimated for 50 emails from January 5, 2026, then it is January 7.
- **AC-7** (unit): Given 0 emails, when the finish date is estimated, then there is no date.

## Test plan
Unit tests with a fake clock in `src/modules/sending/`. Rules tests. One browser test.

### Notes for the developer
Store `settings/sending`: `dailyLimit`. The cloud job reads the same setting in EC-029.

## Edge cases
- The estimate crosses the end of a month or a clock change.
- The limit is changed while a campaign runs: it applies from the next run.

## Out of scope
Applying the limit while sending (EC-029).

## Open questions
- Q5 (not blocking): the default stays 100, which Google documents for free accounts. It covers all sending accounts together (EC-043).
- Assumption: 400 is the highest value, because more is not expected to work with a free account.
