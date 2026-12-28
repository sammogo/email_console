---
id: EC-006
title: Keep a do-not-send list for unsubscribed and bounced addresses
requirements: [REQ-011, REQ-016, REQ-018]
depends_on: [EC-004]
critical: true
---
# EC-006: Keep a do-not-send list for unsubscribed and bounced addresses

## Goal
An unsubscribed or bounced address is blocked from all campaigns, even if the customer is deleted and added again.

**Shows the owner:** "Mark as bounced" and "Unsubscribe" on a customer, and a clear label afterwards.

## User story
As the owner, I want to block an address that bounced or asked to stop, so that it never gets another campaign.

## Acceptance criteria
- **AC-1** (unit): Given an address on the list as unsubscribed, bounced or both, when it is checked, then it may not receive a campaign and every reason is returned.
- **AC-2** (unit): Given a customer with a valid address, when she is checked, then she may receive a campaign if she has no entry on the list, and may not if her entry is damaged or her address is invalid.
- **AC-3** (rules): Given an unsubscribed entry, when an approved account tries to delete it or to remove or change its unsubscribe date, then the write is denied.
- **AC-4** (e2e): Given a customer, when the owner marks her as bounced and confirms, then she shows "Bounced" with the date, and "Undo bounced" removes it.
- **AC-5** (e2e): Given a customer who asked to stop, when the owner chooses "Unsubscribe" and confirms, then she shows "Unsubscribed" with the date and no button to undo it.
- **AC-6** (e2e): Given an unsubscribed customer who was removed from the database, when the owner adds the same address again, then the new customer shows "Unsubscribed".
- **AC-7** (rules): Given a visitor who is signed out, when they read or list `suppressions`, then access is denied.

## Test plan
Unit tests for all combinations of reasons. Rules tests for permanence. Browser tests for both actions. For AC-6, the test removes the customer directly in the emulator.

### Notes for the developer
- `suppressions/{customerId}`: `unsubscribedAt`, `unsubscribedVia`, `bouncedAt`. It contains no name or address, so it can stay after a customer is deleted.
- An unsubscribe cannot be undone (REQ-016). The confirmation before "Unsubscribe" says so.
- One function in `src/modules/suppression/` answers "may she receive a campaign?" and returns the reasons if not. Every later ticket uses it. Groups are not its concern (EC-020).
- "No entry" and "the entry could not be read" are different results. The second never counts as a yes.

## Edge cases
- Undoing "bounced" for a customer who is also unsubscribed: she stays blocked.
- Marking the same address twice keeps the first date.
- Two devices change the same entry at once.

## Out of scope
The public unsubscribe page (EC-025) and finding bounces automatically (REQ-025).

## Open questions
- Assumption: the owner can undo "bounced", because she set it herself and may have picked the wrong customer.
