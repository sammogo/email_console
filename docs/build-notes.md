# Build notes

Points that agents noticed while building, to check before the first real use (EC-038).

| From | Point |
|---|---|
| EC-002 | The real Google sign-in window is untested, because tests block the internet. |
| EC-003 | When Firestore's free daily limit is used up, the app may say "Check your internet connection" instead of naming the limit. This depends on how the real service reports it. |
| EC-003 | Browser tests run only in Chromium. Try the panel once in Safari and Firefox. |
| EC-010 | Saving a full import step (125 addresses, up to 500 records) is proven only in the emulator. Import one large made-up file on the real database first. |
| EC-012 | Changing a group for 249 customers in one step is proven only in the emulator. Try one large made-up group on the real database first. |
| EC-011 | The group page needs only automatic database indexes, but the emulator does not check that. Open a group once on the real database. |

## For later tickets

| For | Point |
|---|---|
| EC-025, EC-028 | The database rules accept only `owner` and `import` in `suppressions.unsubscribedVia`. A ticket that adds another way must extend that list. |
| EC-028 | Save unsubscribe dates in whole milliseconds. Otherwise the panel cannot change a bounce of the same customer afterwards. |
| EC-025, EC-028 | The panel's `unsubscribe()` needs the customer's record. A request from an email link must also work for deleted customers, so it must block every ID in `unsubscribeLinks/{code}` in its own way. |
| EC-021 | A customer can keep the ID of a deleted group. Ignore unknown IDs when reading `groupIds`. |
| EC-014 | `neutralGreeting` stays when the owner types a name later, and no customer screen shows or removes it. |
| EC-025 | Block all IDs in `unsubscribeLinks/{code}` together, as `changeEntries()` does for the button of the owner. |
| EC-034, EC-035, EC-046 | A backup must include `movedAddresses`, `unsubscribeLinks` and `suppressions`. Otherwise an old file can add people again who unsubscribed. The rules do not allow listing the first two. |
| EC-037 | The import page is still called "Check a customer file", although it also saves. Older browser tests use this name. |
| EC-021 | Reuse `useSelection`, `SelectCustomers`, `CustomerList` and `SearchCustomers`. "Clear selection" still works while a save is running, so the message afterwards can name customers who are no longer selected. |
| EC-026 | `fillIn()` uses a regular expression with a lookbehind. Check that Apps Script accepts it when the worker first uses it. |
| EC-017, EC-023, EC-024, EC-030 | Use `footerText()` and `checkDetails()` from `src/modules/campaigns/business-details.ts`. The footer is plain text, so make it safe before using it in HTML. |
| All with a text area | In browser tests, find a text area with `getByRole('textbox', { name })`. An exact `getByLabel()` stops finding it when it holds text. |
| EC-019 | The words for a missing name in the examples cannot contain a field. `checkTemplate()` refuses it. |
| EC-019, EC-047 | `TemplateEditor` takes `start`, `onSaved` and `cancelAddress`, and works at any address. |
| EC-021 | Call `useUnsavedChanges()` from `src/app/leaving.ts`, so that the panel asks before typed work is lost. |
| All with a slow action | Check `useIsOpen()` before changing the address after saving. Otherwise a late reply pulls the owner away from another screen. |
| After the build | Suggest to the project owner that `src/modules/templates/` joins `criticalCode` in `harness/gates.json`, because it decides what customers read. Mutation tests do not cover it now. |
| EC-041 | A picture's description can contain `{{firstName}}`. Nothing fills it in or refuses it yet. |
| EC-047 and others | `changeTemplate()`, `templates.add()` and `templates.replace()` need the pictures. Pictures that are not in the list are deleted. |
| EC-038 | Turning photos upright and making JPEGs is tested only in Chromium. Try a phone photo in Safari and Firefox. A JPEG that is cut off halfway is accepted and shown with a white part. |
