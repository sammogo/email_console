# Build notes

Points that agents noticed while building, to check before the first real use (EC-038).

| From | Point |
|---|---|
| EC-002 | The real Google sign-in window is untested, because tests block the internet. |
| EC-003 | When Firestore's free daily limit is used up, the app may say "Check your internet connection" instead of naming the limit. This depends on how the real service reports it. |
| EC-003 | Browser tests run only in Chromium. Try the panel once in Safari and Firefox. |
| EC-011 | The group page needs only automatic database indexes, but the emulator does not check that. Open a group once on the real database. |

## For later tickets

| For | Point |
|---|---|
| EC-010, EC-025, EC-028 | The database rules accept only `owner` in `suppressions.unsubscribedVia`. A ticket that adds another way must extend that list. |
| EC-028 | Save unsubscribe dates in whole milliseconds. Otherwise the panel cannot change a bounce of the same customer afterwards. |
| EC-010 | The rules do not check that a new customer has an `unsubscribeLinks` entry. Code that adds customers must always save both together. |
| EC-010 | Customers also need `firstNameLower` and `lastNameLower`, which `FirebaseCustomers.add` saves. |
| EC-025, EC-028 | The panel's `unsubscribe()` needs the customer's record. A request from an email link must also work for deleted customers, so it must block every ID in `unsubscribeLinks/{code}` in its own way. |
| EC-008 | Blocked after three QA rounds, all on how the reader finds the separator. Proposed rule: only a separator that stands between the headings may be chosen, and data rows decide only when the headings contain several kinds. |
| EC-009, EC-010 | A row with a problem does not carry its status. A row that says "Unsubscribed" and also has a mistake must still block the address. |
| EC-010 | Change the wording on the import page that says nothing is saved. |
| EC-010 | A file without headings loses its first row, because that row is read as the headings. |
| EC-012, EC-021 | A customer can keep the ID of a deleted group. Ignore unknown IDs when reading `groupIds`. |
| EC-012 | Create, rename and delete groups only through `FirebaseGroups`, because the rules do not check that a group has its `groupNames` entry. |
| EC-010 | Adding a customer (EC-004) may report "already exists" for someone just added, when the reply to the save was lost. Found by reading `FirebaseCustomers.add`, not reproduced. Comparing the link code should solve it. |
