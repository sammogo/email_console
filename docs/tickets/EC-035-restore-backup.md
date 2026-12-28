---
id: EC-035
title: Restore data from a backup safely
requirements: [REQ-020]
depends_on: [EC-034]
critical: true
---
# EC-035: Restore data from a backup safely

## Goal
The owner can bring back her data without resubscribing anyone or sending an old campaign again.

**Shows the owner:** "Restore from backup" in Settings, with a summary before anything changes.

## User story
As the owner, I want to restore my data after a mistake, so that my work is not lost.

## Acceptance criteria
- **AC-1** (e2e): Given a backup and an empty database, when the owner restores it, then customers, groups, templates and settings are the same as before.
- **AC-2** (unit): Given a customer who unsubscribed or bounced after the backup was made, when the backup is restored, then she stays blocked.
- **AC-3** (unit): Given an address that is unsubscribed in the backup but not blocked in the current database, when the backup is restored, then it is blocked with the date from the backup.
- **AC-4** (unit): Given a campaign that was draft, preparing, running or paused in the backup and no longer exists, when it is restored, then it is a draft if it was a draft and "cancelled" otherwise.
- **AC-5** (unit): Given a campaign that still exists, when a backup is restored, then the campaign and its recipients do not change.
- **AC-6** (unit): Given a file that is damaged, from another app or in a newer format, when it is opened, then it is refused and nothing changes.
- **AC-7** (unit): Given a restore stops halfway or reaches the free write limit, when the same file is restored again, then the rest is added and nothing is there twice.

## Test plan
Unit tests with a fake store that stops after any step. A browser test that downloads, clears the emulator and restores.

### Notes for the developer
- Show the number of records to add, change and leave alone, and ask for confirmation.
- Restoring adds and updates, but never deletes. Records created after the backup stay.
- Skip records that are already equal, to save writes.
- The rules for blocks go in `src/modules/suppression/`, and those for campaigns in `src/modules/campaigns/`.
- EC-024 forbids browsers to create a finished or cancelled campaign. Extend `firestore.rules` for this case only: creating a missing campaign as `draft`, `cancelled` or `finished` is allowed, and `running` or `paused` is not. Save its recipients first and the campaign last, so that a stopped restore can be repeated. Recipients may therefore be written while their campaign does not exist.
- The public rules for `unsubscribes` stay as they are. Restore saved requests as entries on the do-not-send list instead.

## Edge cases
- The backup left out the recipients of old campaigns (EC-034, AC-5).
- The whole database was lost: unsubscribes after the backup date are unknown. When the current database is empty, the summary warns about this and names the date of the backup.
- A campaign is running during the restore.
- A backup with a customer whose address was changed later: both customers exist, and a block on either stays.

## Out of scope
Pictures and customers who were deleted after the backup (EC-046, which must be done before the app goes online). Going back to an exact earlier state by deleting newer records.

## Open questions
- Assumption: names, groups and templates from the backup replace the current ones when both exist. The summary shows this before she confirms.