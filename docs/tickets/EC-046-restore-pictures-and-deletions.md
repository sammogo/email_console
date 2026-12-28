---
id: EC-046
title: Restore pictures, but not deleted customers
requirements: [REQ-020, REQ-027, REQ-028]
depends_on: [EC-035]
critical: true
---
# EC-046: Restore pictures, but not deleted customers

## Goal
A restore brings the pictures back, but does not bring back a customer who was deleted on purpose.

**Shows the owner:** the restore summary says how many deleted customers are left out.

## User story
As the owner, I want a restore to respect deletions, so that a customer who asked to be removed stays removed.

## Acceptance criteria
- **AC-1** (unit): Given a customer who was deleted after the backup was made, when it is restored, then she is not added.
- **AC-2** (unit): Given that customer is in a campaign that the restore brings back, when it is restored, then her entry has no name or address and the totals equal those in the backup.
- **AC-3** (unit): Given she was deleted and later added again, when the backup is restored, then her current record is unchanged.
- **AC-4** (unit): Given templates and finished campaigns with pictures, when they are restored into an empty database, then every picture has the same bytes, description and position.
- **AC-5** (unit): Given a backup with a picture that is over 100 KB or not a JPEG, when it is opened, then it is refused and nothing changes.
- **AC-6** (unit): Given a chosen sending account, when a backup is restored, then the choice and the connected accounts are unchanged.
- **AC-7** (e2e): Given a backup and a customer who was deleted after it, when the owner restores it, then the summary says "1 deleted customer is left out" and she is not in the list.

## Test plan
Unit tests with a fake store. A browser test that downloads, deletes and restores.

### Notes for the developer
- A customer is left out if `erasures/{her link code}` exists now or in the backup file. The backup contains her link code, so no dates are compared.
- Save the pictures of a campaign like its recipients: before the campaign itself (EC-035). Rules that allow this are limited to a campaign that does not exist yet.

## Edge cases
- The database was lost completely after the deletion: the app cannot know about the deletion, unless it is in the backup. The summary reminds the owner to check this.
- She deleted a customer by mistake: she adds her again by hand. An unsubscribe still counts.
- A picture in the backup belongs to a template that still exists: the version in the backup replaces it, like the text.

## Out of scope
Bringing back a deleted customer through a restore.

## Open questions
None.
