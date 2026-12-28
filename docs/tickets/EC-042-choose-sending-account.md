---
id: EC-042
title: Choose the sending account in Settings
requirements: [REQ-022, REQ-026]
depends_on: [EC-003]
critical: true
---
# EC-042: Choose the sending account in Settings

## Goal
The owner chooses which connected Gmail account sends, and always knows why nothing is sent.

**Shows the owner:** a list of connected Gmail accounts in Settings, with one chosen.

## User story
As the owner, I want to choose the Gmail account in the panel, so that I can change it without a developer.

## Acceptance criteria
- **AC-1** (e2e): Given two connected accounts, when the owner chooses the second and confirms, then only the second is marked "Sends your emails", also after a reload.
- **AC-2** (e2e): Given no connected account, when she opens Settings, then it says that nothing can be sent, explains that an account is connected once by hand, and has no field for an address, password or token.
- **AC-3** (rules): Given an approved account, when it tries to create, change or delete an entry in `senders`, then the write is denied, while reading works.
- **AC-4** (rules): Given an approved account, when it chooses a sender that is not in `senders`, or a visitor who is signed out reads `senders` or `settings/sender`, then access is denied.
- **AC-5** (unit): Given a connected account whose last run was more than 60 minutes ago, when the list is shown, then it is marked "Not responding" and cannot be chosen.
- **AC-6** (e2e): Given a running campaign with 6 emails remaining, when she chooses another account, then the confirmation says that these 6 will come from the new address and that the daily limit does not start again.
- **AC-7** (unit): Given no account is chosen, or the chosen one is not connected or is not responding, when sending is checked, then each case has its own plain reason and next step.

## Test plan
Unit tests with a fake clock. Rules tests. Browser tests with entries prepared in the emulator.

### Notes for the developer
- `senders/{id}`: `email`, `lastRunAt`, `emailsLeft`. The ID comes from the address, as for customers (EC-004). Only the cloud job writes it (EC-043).
- `settings/sender`: `senderId`. One field, so there can never be two active accounts.
- Apps Script always sends as the account that created the timer. The panel therefore chooses between connected accounts, and cannot give access to a new one.
- The checks go in `src/modules/sending/`. EC-023 and EC-037 use them too.

## Edge cases
- One connected account is not chosen automatically.
- The chosen account stops responding: it stays chosen, with a warning.
- Accounts not seen for 30 days are hidden, unless they are chosen.
- Two devices choose different accounts: the last one wins.

## Out of scope
Connecting an account (EC-038), and sending from several accounts at once to get around Google's limit.

## Open questions
- Assumption: switching during a campaign is allowed. The owner can pause first if she prefers.
