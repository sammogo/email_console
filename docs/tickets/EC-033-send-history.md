---
id: EC-033
title: Show the history of sent campaigns
requirements: [REQ-019]
depends_on: [EC-032]
critical: false
---
# EC-033: Show the history of sent campaigns

## Goal
The owner can look up what was sent, when, by whom and to how many customers.

**Shows the owner:** a history list under Campaigns.

## User story
As the owner, I want to see earlier campaigns, so that I do not repeat myself and can answer questions.

## Acceptance criteria
- **AC-1** (e2e): Given a finished campaign, when the owner opens the history, then it shows the name, confirmation date, finish date, who confirmed it and how many were sent.
- **AC-2** (e2e): Given a campaign that was cancelled after 4 emails, when the history opens, then it shows "Cancelled" and "4 sent".
- **AC-3** (e2e): Given a finished campaign whose template was changed or deleted, when she opens it, then it shows the email as it was sent.
- **AC-4** (e2e): Given campaigns from several dates, when the history opens, then the newest is first, and drafts are not in it.
- **AC-5** (unit): Given 60 campaigns, when the history opens, then at most 20 are read and "Show more" reads the next 20.
- **AC-6** (e2e): Given no campaigns were sent, when the history opens, then it says so and links to "New campaign".

## Test plan
Unit test for read counts. Browser tests with prepared campaigns.

### Notes for the developer
Everything needed is saved with the campaign in EC-024. Sort by `confirmedAt`, which drafts do not have, so no composite index is needed.

## Edge cases
- The person who confirmed it no longer has access: the address is still shown.
- Two campaigns with the same name.

## Out of scope
Statistics about opens or sales, and deleting history.

## Open questions
None.
