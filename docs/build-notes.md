# Build notes

Points that agents noticed while building, to check before the first real use (EC-038).

| From | Point |
|---|---|
| EC-002 | The real Google sign-in window is untested, because tests block the internet. |
| EC-003 | When Firestore's free daily limit is used up, the app may say "Check your internet connection" instead of naming the limit. This depends on how the real service reports it. |
| EC-003 | Browser tests run only in Chromium. Try the panel once in Safari and Firefox. |

## For later tickets

| For | Point |
|---|---|
| EC-010, EC-025, EC-028 | The database rules accept only `owner` in `suppressions.unsubscribedVia`. A ticket that adds another way must extend that list. |
| EC-028 | Save unsubscribe dates in whole milliseconds. Otherwise the panel cannot change a bounce of the same customer afterwards. |
| EC-010 | The rules do not check that a new customer has an `unsubscribeLinks` entry. Code that adds customers must always save both together. |
| EC-010 | Customers also need `firstNameLower` and `lastNameLower`, which `FirebaseCustomers.add` saves. |
| EC-011 | Add `groupIds` to the customer fields that the rules allow. Changing an address already copies every saved field. |
| EC-025, EC-028 | The panel's `unsubscribe()` needs the customer's record. A request from an email link must also work for deleted customers, so it must block every ID in `unsubscribeLinks/{code}` in its own way. |
