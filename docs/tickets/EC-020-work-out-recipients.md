---
id: EC-020
title: Work out who receives a campaign and who is skipped
requirements: [REQ-011, REQ-016, REQ-018]
depends_on: [EC-006, EC-011]
critical: true
---
# EC-020: Work out who receives a campaign and who is skipped

## Goal
From the owner's choice, one function returns the exact recipients and the reason for everyone who is skipped.

**Shows the owner:** nothing yet. EC-021 and EC-023 show the result.

## User story
As the owner, I want the right people chosen and nobody twice, so that I can trust the list.

## Acceptance criteria
- **AC-1** (unit): Given the choice "Everyone", when recipients are worked out, then all customers with a valid address who are not unsubscribed or bounced are included.
- **AC-2** (unit): Given a customer who is in two chosen groups and also selected by hand, when recipients are worked out, then she is included once.
- **AC-3** (unit): Given a customer who is in a chosen group and in an excluded group, when recipients are worked out, then she is skipped as "In an excluded group".
- **AC-4** (unit): Given chosen customers who are unsubscribed, bounced or without a valid address, when recipients are worked out, then each is skipped with that reason.
- **AC-5** (unit): Given a customer who is unsubscribed, bounced and in an excluded group, when she is skipped, then she is counted once, as "Unsubscribed".
- **AC-6** (unit): Given any choice, when recipients are worked out, then included plus skipped equals the number of different customers chosen.
- **AC-7** (unit): Given an empty choice, a deleted group or an empty group, when recipients are worked out, then there are 0 recipients and never "everyone".

## Test plan
Unit tests in `src/modules/campaigns/`, including mixed cases with all reasons.

### Notes for the developer
- The order of reasons is: unsubscribed, bounced, excluded group, invalid address.
- Reuse the check from EC-006.
- Read only the chosen groups or customers, and the do-not-send list once. "Everyone" reads each customer once.

## Edge cases
- The same group is chosen and excluded: nobody is included.
- A selected customer was deleted.
- The do-not-send list cannot be read: fail with a message, and never treat it as empty.

## Out of scope
The screens, and saving the list (EC-024).

## Open questions
- Assumption: excluding a group also wins over a customer who was selected by hand.
