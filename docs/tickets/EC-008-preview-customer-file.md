---
id: EC-008
title: Preview a customer file before importing
requirements: [REQ-002]
depends_on: [EC-004]
critical: false
---
# EC-008: Preview a customer file before importing

## Goal
The owner sees what is in her CSV file and what is wrong with it, before anything is saved.

**Shows the owner:** a preview table and a list of problem rows.

## User story
As the owner, I want to check my file first, so that mistakes do not end up in my customer list.

## Acceptance criteria
- **AC-1** (unit): Given a CSV file with quoted commas, quotes and line breaks inside a field, when it is read, then every field has the exact original text.
- **AC-2** (unit): Given the same rows separated by commas, semicolons or tabs, with or without a byte order mark, and headings that contain only that one kind of separator outside quotation marks, when each file is read, then that separator is used and the results are equal, whatever the rows contain. This includes rows with two addresses in one field, and quoted notes with addresses on lines of their own.
- **AC-3** (unit): Given headings such as "E-mail", "First Name" and "Surname", when the file is read, then the address, first name and last name columns are chosen automatically.
- **AC-4** (e2e): Given a file whose headings are not recognized, when the owner chooses the columns herself, then the preview uses her choice.
- **AC-5** (e2e): Given a file with 3 good rows, 1 row without an address and 1 with "ana@", when it is opened, then the preview shows 3 ready and 2 problem rows with their row number and reason.
- **AC-6** (e2e): Given an open preview, when the owner leaves the page, then the customer list is unchanged.
- **AC-7** (unit): Given an empty file, a file with only headings, one over 5 MB or one that is not text, when it is opened, then each is refused with its own plain message.
- **AC-8** (unit): Given headings that contain several kinds of separator outside quotation marks, when only one of these gives an address heading recognized as in AC-3, then that one is used, whatever the rows contain. Example: `Email;Name, first` is read as "Email" and "Name, first", also when the rows hold only `ana@example.com`.

## Test plan
Unit tests for reading files and choosing columns. Browser tests with made-up files in `tests/fixtures/`.

### Notes for the developer
- The file is read in the browser only and is not stored or logged.
- Address checks come from EC-004. The status column can be chosen too, and is used in EC-010.
- Prefer a small own reader. Explain it in the report if a package is really needed.

## Edge cases
- Accented names from a file saved in an older Windows text format: warn when unreadable characters appear.
- Rows with too few or too many fields, and blank rows at the end.
- Two columns with the same heading.

## Out of scope
Duplicates (EC-009), saving (EC-010) and Excel files.

## Open questions
- Assumption: a file may have up to 10,000 rows and 5 MB. The first list has 1,496 records.
- Assumption: the preview shows the first 20 good rows and all problem rows.
- Assumption: when the headings contain several kinds of separator and AC-8 does not settle which one to use, the file has more than one valid reading. The reader then makes its best choice from the rows, and equal results are not guaranteed. The preview shows the result, so that the owner notices before anything is saved. No screen for choosing the separator is added.
