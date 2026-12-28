---
id: EC-009
title: Resolve duplicate addresses in the file
requirements: [REQ-003]
depends_on: [EC-008]
critical: true
---
# EC-009: Resolve duplicate addresses in the file

## Goal
Rows with the same address become one customer, and the owner decides which name to use when they differ.

**Shows the owner:** a short list of addresses with different names, each with simple choices.

## User story
As the owner, I want to choose the right name for a shared address, so that nobody is greeted with the wrong name.

## Acceptance criteria
- **AC-1** (unit): Given rows for "ana@example.com" and "ANA@example.com" with the names "Ana" and "ANA ", when they are combined, then the result is one customer named "Ana" and no question is asked.
- **AC-2** (unit): Given one row with a last name and one without for the same address and first name, when they are combined, then the last name is kept.
- **AC-3** (unit): Given the names "Ana" and "Mia" for one address, when they are combined, then the address is reported as a conflict with both names and no name is chosen.
- **AC-4** (e2e): Given a conflict, when the owner picks a name, then the preview shows one customer with that name.
- **AC-5** (e2e): Given a conflict, when the owner picks "Neutral greeting", then the preview shows that customer without a name in emails.
- **AC-6** (e2e): Given 3 open conflicts, when the owner chooses "Neutral greeting for all remaining", then none are open.
- **AC-7** (e2e): Given at least one open conflict, when the owner looks at the import button, then it is disabled and the number of open conflicts is shown.

## Test plan
Unit tests for combining rows. Browser tests for the choices, including on a phone.

### Notes for the developer
- Put the combining rule in `src/modules/suppression/`, next to the address rule from EC-004, so that mutation tests cover it.
- Store the choice as `neutralGreeting: true` on the customer. EC-014 then uses the fallback instead of a name.

## Edge cases
- Three or more rows for one address.
- The same first name with different last names is also a conflict.
- One row has a name and the other has none: use the name.
- About 40 conflicts, as expected in the first file, must stay usable on a phone.

## Out of scope
Finding one person who uses two addresses.

## Open questions
- Assumption: when names differ only in capitals or spaces, the version that is not all capitals or all lower-case is used.
