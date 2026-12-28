---
id: EC-028
title: Check unsubscribes and bounces right before each email
requirements: [REQ-016, REQ-018]
depends_on: [EC-025, EC-027]
critical: true
---
# EC-028: Check unsubscribes and bounces right before each email

## Goal
An unsubscribe or a bounce works at once, even in a campaign that is already being sent.

**Shows the owner:** a customer who unsubscribes during a campaign is skipped, with the reason.

## User story
As a customer, I want my unsubscribe to count immediately, so that I do not get another email.

## Acceptance criteria
- **AC-1** (unit): Given a waiting recipient who unsubscribed after the campaign was confirmed, when her turn comes, then she gets no email and is "skipped" as "Unsubscribed".
- **AC-2** (unit): Given two waiting recipients, when the second unsubscribes while the first email is being sent, then the second gets no email.
- **AC-3** (unit): Given a waiting recipient who was marked as bounced or was deleted, when her turn comes, then she gets no email and is "skipped" with that reason.
- **AC-4** (unit): Given the check cannot be completed because the database does not answer, when her turn comes, then no email is sent and she stays "waiting".
- **AC-5** (unit): Given a new unsubscribe request, when the job runs, then the address is on the do-not-send list, the request is marked as applied, and this also happens when no campaign is running.
- **AC-6** (unit): Given a link that belongs to an old and a new address, when its request is applied, then both addresses are blocked.
- **AC-7** (unit): Given a request was only half applied when the job crashed, when it runs again, then the address is blocked and the first date is kept.

## Test plan
Unit tests that change the data between any two steps of a run.

### Notes for the developer
- Before each email, read the customer, her block entry and `unsubscribes/{linkCode}` in one call. Reuse the check from EC-006.
- Check the saved request itself, because it may not be applied yet.
- At the start of each run, apply requests with `applied: false`.

## Edge cases
- A request for a customer who was deleted: her address is still blocked.
- A changed address: the old recipient entry is skipped as "Customer deleted or address changed".
- More than 100 new requests at once.

## Out of scope
Recalling an email that Gmail already accepted.

## Open questions
None.
