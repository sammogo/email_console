---
id: EC-023
title: Review a campaign before sending
requirements: [REQ-012, REQ-017, REQ-026, REQ-027]
depends_on: [EC-018, EC-019, EC-021, EC-022, EC-041, EC-042]
critical: true
---
# EC-023: Review a campaign before sending

## Goal
Before anything is sent, the owner sees exactly what goes out, to how many people, who is skipped and when it will be finished.

**Shows the owner:** one review page with all important facts.

## User story
As the owner, I want a last look, so that I do not send a mistake to all my customers.

## Acceptance criteria
- **AC-1** (e2e): Given a draft, when the owner opens the review, then it shows the email preview with its pictures, the sending address, the number of recipients and the expected finish date.
- **AC-2** (e2e): Given 2 unsubscribed customers and 1 bounced, when the review opens, then it shows "3 skipped" with the number for each reason, and each reason opens a list of names.
- **AC-3** (unit): Given incomplete business details, no chosen sending account, a chosen account that is not connected, 0 recipients, a deleted template or a template with problems, when the review is checked, then sending is blocked and every cause is listed.
- **AC-4** (e2e): Given a blocked review, when the owner looks at "Confirm and send", then it is disabled and each cause links to the screen that fixes it.
- **AC-5** (unit): Given a review older than 15 minutes, when it is checked, then it must be refreshed before confirming.
- **AC-6** (e2e): Given a template that still contains "[product name]", when the review opens, then a warning shows that part but does not block sending.

## Test plan
Unit tests for all causes that block sending, in `src/modules/campaigns/`. Browser tests for the page.

### Notes for the developer
Use EC-020 for the numbers, EC-017 for the email and EC-022 for the date. Keep the worked-out list, because EC-024 saves exactly this list. "Confirm and send" does nothing yet and is connected in EC-024.

## Edge cases
- Every chosen customer is skipped: say so, show the reasons, and link back to the choice of recipients.
- 1,400 skipped names must not slow down a phone: show 50 at a time.
- Another campaign is still running: the finish date includes it.
- The chosen sending account is not responding (EC-042): warn, but do not block, because it may only be a short problem.

## Out of scope
Saving and sending (EC-024).

## Open questions
None.
