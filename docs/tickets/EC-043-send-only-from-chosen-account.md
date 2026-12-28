---
id: EC-043
title: Send only from the chosen account
requirements: [REQ-013, REQ-014, REQ-026]
depends_on: [EC-028, EC-029, EC-042]
critical: true
---
# EC-043: Send only from the chosen account

## Goal
Every connected copy of the cloud job reports itself, but only the chosen account sends. Switching never causes a second email or a higher daily limit.

**Shows the owner:** connected accounts appear in Settings by themselves.

## User story
As the owner, I want exactly one account to send, so that customers always see the address I chose.

## Acceptance criteria
- **AC-1** (unit): Given a connected copy, when it runs, then `senders` holds its own address, the time and the emails left today, and no token.
- **AC-2** (unit): Given no account is chosen, or another one is chosen, or the job cannot read its own address, when it runs with waiting emails, then it sends nothing and they stay "waiting".
- **AC-3** (unit): Given the chosen account changes while a run is sending, when the next recipient's turn comes, then the old account sends nothing more and the new one continues with that recipient.
- **AC-4** (unit): Given account A sent 100 emails in the last 24 hours with a limit of 100, when the owner chooses account B, then B sends nothing until 24 hours after the first of them.
- **AC-5** (unit): Given two copies run at the same moment and only 1 email is left under the limit, when both try to send, then exactly 1 email is sent.
- **AC-6** (unit): Given an account that is not chosen, when it runs with a new unsubscribe request, then it applies the request, and a second copy applying it too changes nothing.
- **AC-7** (unit): Given an email that account A left as "sending" in a crash, when account B is chosen and runs more than 10 minutes later, then it becomes "uncertain" and B does not send it.

## Test plan
Unit tests with two jobs, one shared fake queue and changes between any two steps.

### Notes for the developer
- The own address comes from `Session.getEffectiveUser().getEmail()`, cleaned as in EC-004.
- Script locks are not shared between copies. Safety comes from saving `worker/state` and the recipient together, both with a check on the update time. If this is refused, read again before deciding.
- Read `settings/sender` together with the checks right before each email (EC-028).
- `worker/state` counts the emails of all accounts together, on purpose. Changing accounts to get around Google's limit is not allowed.
- Save the sender's ID with each recipient.

## Edge cases
- Two copies belong to the same account: both match, and AC-5 still holds.
- The first run ever: the account reports itself and sends nothing.
- The chosen account has fewer emails left than the setting allows (EC-029, AC-4).

## Out of scope
A separate limit for each account.

## Open questions
None.
