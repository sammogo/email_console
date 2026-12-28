---
id: EC-010
title: Save the import without duplicates or resubscribing anyone
requirements: [REQ-002, REQ-003, REQ-016]
depends_on: [EC-006, EC-009]
critical: true
---
# EC-010: Save the import without duplicates or resubscribing anyone

## Goal
The checked file becomes customers. Importing again is always safe.

**Shows the owner:** her whole customer list in the app, with a summary of what was added.

## User story
As the owner, I want to import my list and repeat it safely, so that I do not have to worry about mistakes.

## Acceptance criteria
- **AC-1** (e2e): Given a checked file with 3 new customers, when the owner confirms the import, then the list has 3 more customers and the summary says "3 added, 0 updated, 0 unchanged".
- **AC-2** (unit): Given a file that was already imported, when it is imported again, then no customer is added and nothing is written.
- **AC-3** (unit): Given a customer who unsubscribed or bounced, when a file with her address is imported with any status text, then she stays blocked.
- **AC-4** (unit): Given new addresses with the status "Subscribed", "Never subscribed" or nothing, when they are imported, then they become normal customers who may receive campaigns.
- **AC-5** (unit): Given a row with the status "Unsubscribed", when it is imported, then that address is put on the do-not-send list.
- **AC-6** (unit): Given an existing customer named "Ana" and a file with another name for her address, when it is imported, then "Ana" stays, and only empty fields are filled in.
- **AC-7** (unit): Given an import of 1,400 customers that stops halfway, when the same file is imported again, then the missing customers are added and nobody is there twice.

## Test plan
Unit tests with a fake store that can stop after any step. A browser test for the full import.

### Notes for the developer
- Put the rules for the status column and blocks in `src/modules/suppression/`, which has mutation tests.
- Save in groups of at most 500 writes. A customer, her link and her block entry belong in the same group.
- Read at most one customer and one block entry per row.
- The first import needs about 2,900 writes, well below the free 20,000 a day.

## Edge cases
- The daily free limit is reached during the import: say how many were saved and that the same file can be used tomorrow.
- A customer was changed in another window after the preview.
- The owner closes the page during the import: warn her first.
- "Unsubscribed" in any capitals, with spaces around it.
- Several rows for one address, and only one says "Unsubscribed": the address is blocked.

## Out of scope
Deleting customers who are missing from a newer file, and adding a file to a group.

## Open questions
- Assumption: names that the owner edited win over names in a file.
