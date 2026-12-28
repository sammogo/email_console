---
id: EC-007
title: Search, edit and delete customers
requirements: [REQ-004, REQ-016]
depends_on: [EC-006]
critical: true
---
# EC-007: Search, edit and delete customers

## Goal
The owner can find a customer quickly and correct or remove her, without losing an unsubscribe.

**Shows the owner:** a search box and an edit page.

## User story
As the owner, I want to find and correct a customer, so that emails use the right name and address.

## Acceptance criteria
- **AC-1** (e2e): Given customers "Ana Lopez" and "Mia Stone", when the owner searches for "lop", "ANA" or "ana@", then only Ana is listed.
- **AC-2** (unit): Given 1,400 customers, when a search runs, then at most 150 customers are read.
- **AC-3** (e2e): Given a customer, when the owner changes her name and saves, then the list shows the new name after a reload.
- **AC-4** (unit): Given an unsubscribed or bounced customer, when her address is changed, then the new address is blocked for the same reasons and the old entry stays.
- **AC-5** (unit): Given a customer whose address was changed, when the unsubscribe link from an older email is looked up, then it points to both the old and the new address.
- **AC-6** (e2e): Given a customer, when the owner changes her address to one that another customer has, then nothing is saved and a message names the problem.
- **AC-7** (e2e): Given an unsubscribed customer, when the owner deletes her, confirms and adds the same address again, then the new customer shows "Unsubscribed".

## Test plan
Unit tests for address changes and read counts. Browser tests for search, edit and delete.

### Notes for the developer
- Search matches the start of the first name, last name or address, ignoring capitals. Store lower-case copies of the names and use three limited queries.
- A new address means a new customer ID. Create the new record, block entry and link, and delete the old record, in one step.
- Changing the address keeps her groups and link code. The rule for carrying blocks over goes in `src/modules/suppression/`.
- Deleting removes the customer, but keeps her `unsubscribeLinks` and `suppressions` entries, so that links in old emails still work.
- The delete dialog says: "Ana will be deleted. This cannot be undone. If she unsubscribed, her address stays blocked." EC-045 adds the sentences about past campaigns.

## Edge cases
- No results: show "No customers found" and a button to clear the search.
- The customer was deleted on another device while this page is open.
- A search with only spaces shows the normal list.

## Out of scope
Finding text in the middle of a word, and removing a deleted customer from past campaign records (EC-045).

## Open questions
None.
