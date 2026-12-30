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
| After the build | The import page is still called "Check a customer file", although it also saves. Older browser tests use this name. |
| EC-021 | Reuse `useSelection`, `SelectCustomers`, `CustomerList` and `SearchCustomers`. "Clear selection" still works while a save is running, so the message afterwards can name customers who are no longer selected. |
| EC-026 | `fillIn()` uses a regular expression with a lookbehind. Check that Apps Script accepts it when the worker first uses it. |
| EC-017, EC-023, EC-024, EC-030 | Use `footerText()` and `checkDetails()` from `src/modules/campaigns/business-details.ts`. The footer is plain text, so make it safe before using it in HTML. |
| All with a text area | In browser tests, find a text area with `getByRole('textbox', { name })`. An exact `getByLabel()` stops finding it when it holds text. |
| EC-019 | The words for a missing name in the examples cannot contain a field. `checkTemplate()` refuses it. |
| EC-019, EC-047 | `TemplateEditor` takes `start`, `onSaved` and `cancelAddress`, and works at any address. |
| EC-021 | Call `useUnsavedChanges()` from `src/app/leaving.ts`, so that the panel asks before typed work is lost. |
| All with a slow action | Check `useIsOpen()` before changing the address after saving. Otherwise a late reply pulls the owner away from another screen. |
| After the build | Suggest to the project owner that `src/modules/templates/` joins `criticalCode` in `harness/gates.json`, because it decides what customers read. Mutation tests do not cover it now. |
| EC-021, EC-023 | `workOutRecipients()` can also skip a customer as `damaged-entry`. Show a text for it. Up to 50 queries run one after another for 1,500 customers selected by hand, so show that it is working. |
| EC-047 and others | `changeTemplate()`, `templates.add()` and `templates.replace()` need the pictures. Pictures that are not in the list are deleted. |
| EC-038 | Turning photos upright and making JPEGs is tested only in Chromium. Try a phone photo in Safari and Firefox. A JPEG that is cut off halfway is accepted and shown with a white part. |
| EC-018, EC-023, EC-031 | `loadSendingAccounts()` in `src/modules/sending/sending-account.ts` says whether the chosen account can send, with a reason and next step. |
| EC-024 | A confirmed campaign needs `status: 'running'` and `counts` with `total`, `sent`, `failed`, `uncertain` and `skipped`. Settings already reads them. EC-021 extends the rules block of `campaigns`. |
| Owner | When this device's clock is more than an hour wrong, every sending account shows "Not responding". The advice to check the clock appears only for a chosen account. |
| EC-021, EC-023 | `workOutRecipients()` ignores a deleted excluded group and names it in `missing.groupIds`. Then stop and say so, because its former members could receive the campaign. |
| EC-021 | A customer's ID belongs to her address. Save the link code of a selected customer too, so that nobody else is chosen when addresses change. |
| EC-028 | When a request to unsubscribe is applied, also follow `movedAddresses`. An old link of a customer who was deleted and added again can miss her newest address. |
| EC-023, EC-029 | The finish date of EC-022 is an estimate. It counts calendar days on this device. Give it `remainingInRunning()` as the emails that wait first. |
| EC-029 | Read the limit with `readDailyLimit()`, and send nothing when that read fails. The highest limit, 400, is in both `firestore.rules` and `src/modules/sending/daily-limit.ts`. |
| EC-026 | The worker must not call `checkTemplate()`, because it uses `URL`, which Apps Script does not have. Check that Apps Script also accepts `\p{…}` in regular expressions. The site address must be the real one, never `http://127.0.0.1`. |
| All that add a collection | Add every new collection of `firestore.rules` to `CLOSED` in `tests/rules/unsubscribes-visitor.test.ts`. That test fails when one is missing. |
| All that change `src/adapters/` | Also run `npm run test:rules`, even when `firestore.rules` did not change. Those tests use the real connection code without a browser. |
| EC-028 | The job must be able to list and change `unsubscribes`. Visitors can only create a request and read one by its code. |
| EC-038 | On the real site, check that `/unsubscribe` opens, that it loads `/__/firebase/init.json`, and that a link still works when an email app writes `#` as `%23`. |
| EC-023 | `partsToReplace()` in `src/modules/templates/starter-templates.ts` names the parts such as "[product name]" for the warning. It also needs the pictures, because customers can read their descriptions. |
| EC-026, EC-038 | `Services.siteAddress` is the address where the panel is open. The job's `SITE_URL` must be the same address, or the preview and the real email have different unsubscribe links. |
| EC-023, EC-030 | Reuse `EmailPreview` and `MissingParts` from `src/app/` to show an email and what is missing in it. |
| EC-038 | Check an email with pictures in the real Gmail and Outlook, on a phone and a computer. |
| EC-023, EC-024 | A draft also stores `audience.linkCodes`, in the order of `customerIds`. An ID belongs to an address, so both together name a customer. |
| EC-023 | "Review" in `CampaignEditor.tsx` only shows a placeholder. `reviewing` there is never reset, so replace it. |
| EC-024 | The rules let the panel change only drafts, and the campaign list shows only drafts. Add the status changes and the other statuses. |
| All that select customers | Change a selection only through `useSelection()`. While `isReading` is true, everything that uses the selection must wait. |
| EC-024 | Save exactly the `Review` that the owner saw (`src/modules/campaigns/review.ts`), and call `checkReview()` again when confirming. When the draft, its template or its recipients changed on another device after the review, save nothing and show the new review. |
| EC-038 | Saving the largest template together with a new campaign that has 1,500 selected customers is proven only in the emulator. Try it once on the real database. |
| After the build | Small tests are missing for the three buttons of `CampaignEditor.tsx`: a failed "Review" after a failed "New template", "Review" and "New template" pressed while the other one saves, a double press on "Review", and leaving during a slow "Review". They were checked only by reading. |
| After the build | Some tests in `CampaignTemplatePage.test.tsx` and `CampaignPage.test.tsx` read the messages directly after a press. If one fails only on a busy computer, let it wait with `waitFor`. |
| EC-026, EC-027 | The job uses only campaigns with `status: 'running'`, oldest `confirmedAt` first. The frozen email is in `template` and `details`. The site address is not saved with it. Recipients start with `status: 'waiting'` and `attempts: 0`. |
| EC-027, EC-032 | Add every new campaign status to `STATUSES` in `src/adapters/firebase-campaigns.ts`, to the `Campaign` type and to `STATUS_NAMES`. Otherwise the campaign is not listed and opens as "does not exist". The rules for these changes are still closed. |
| EC-038 | Confirming saves up to 400 recipients in one step, and the rules look up the same 2 documents for each. The emulator accepts it. Confirm one large made-up campaign on the real database, before the cloud job runs there. |
| EC-027 | Sort campaigns by `confirmedAt` in code, because sorting in Firestore needs an index and the emulator does not say so. After `maybe-saved`, read again before deciding, because a blind retry can report the job's own save as "changed". |
| EC-028 | `database.find()` has no next page, and cannot remove a field or delete a record. Work through a batch and ask again. |
| EC-029 | Google's quota page (read on 2026-12-29) counts recipients, not emails: 100 a day for a free account. It resets 24 hours after the first request, not at midnight. The same page allows 90 minutes a day for all timer runs together, so the timer must not run too often or too long. |
| EC-029 | Ask `gmail.emailsLeft()` before the first email. It does not depend on the language of Google's messages. An unknown message makes a recipient "uncertain". |
| EC-043 | `Session` is not in the `AppsScript` type yet, and our SHA-256 helper uses promises. Use `Utilities.computeDigest`. |
| EC-038 | Only a real account can prove the exact error messages of Gmail, `tryLock(0)`, and names with accents or emoji in a subject. |
| EC-028 | Apply waiting requests at the start of `run()` in `src/modules/sending/send-queue.ts`, and check each recipient in `#sendTo()` before "sending" is saved. `saveOutcome()` already accepts `skipped`. `read()` fails for a damaged record on purpose, because it must never mean "not blocked". |
| EC-029 | `#isOver()` in `send-queue.ts` ends a run. Give back the place in the daily limit after "limit-reached" and "too-late". Two copies of the job share that counter. |
| EC-038 | If `worker/state` holds a kind of value the job does not know, every run fails until that record is deleted by hand in the Firebase console. The job itself never writes such a value. |
| EC-032, EC-043 | Read the campaign's status and `settings/sender` in the same call as the last check, in `src/modules/sending/check-before-email.ts`. |
| EC-038 | `unsubscribes` is searched by `at`. Firestore indexes single fields by itself, but the emulator cannot prove it. Check one run on the real database. |
| Owner | An unsubscribe blocks every address the link ever had. If a customer was saved with somebody else's address by mistake, and she unsubscribes later, that address is blocked too, because its owner may have received her emails. It cannot be undone. |
| EC-038 | Only a real account can prove that `Session.getEffectiveUser().getEmail()` returns the address in a timer run, that it is the address `MailApp` sends from, that `Utilities` gives and accepts bytes from -128 to 127, and that two accounts can write to one project. |
| EC-038 | "Could not read the address" also appears when the address has characters we refuse. If Gmail does not tell how many emails are left, the account does not appear in Settings. |
| After the build | A comment in `src/app/ShownCampaign.tsx` lost a space: `"3 waiting",or`. |
| After the build | A template that repeats a name hundreds of times can pass the limit of 200 KB per email, when the name or its replacement is very long. Such emails end as "failed" for everybody, and are not sent twice. Suggested ticket: refuse them in `buildEmail()` with "This email is too long", so that the preview and the review warn before sending. |
| EC-038 | Send one test with pictures and check it in a real inbox. This also proves that the real Firestore deletes the pictures of the test afterwards. |
| After the build | Two small tests are missing for the limit report in `src/modules/sending/own-account.ts`: exactly two failed reads, and a failed read that takes more than a minute near the end of a run. They were checked only by reading. |
| After the build | `src/modules/sending/qa-probe.test.ts` is a real test with 300 random runs. A fitting name is `random-reports.test.ts`. |
| EC-038 | The page can only say that an account reached its limit when that account runs the newest version of the job. Update the job in every account. |
| EC-038 | The list of recipients asks for one status, ordered by document ID, 50 at a time. This should need no extra index, but the emulator cannot prove it. Open each list once on the real database. |
| Owner | The finish date does not count waiting test emails, and is too early when Gmail allows fewer emails than the daily limit in Settings. |
| EC-038 | Update the job in every connected account at the same time. An old version does not look at the status right before Gmail, and does not know `started`, `finishedAt` or `erasures`. |
| After the build | After a report about the daily limit, the page of another campaign can still count a campaign that was paused since then as "sent first". The next run corrects it. Found only by reading. |
| After the build | In the main folder, Lint also reads the copies in `.claude/worktrees/` and can run out of memory. Remove the copies before the complete run, or let the owner approve `.claude` in the ignore list of `eslint.config.js`. |
| After the build | GitHub stops a check after 45 minutes, but the complete mutation tests take longer on this computer. The limit in `.github/workflows/ci.yml` may need to be higher. |
| EC-038 | Open the history with more than 20 campaigns once on the real database, because the emulator does not check indexes. |
| After the build | A campaign opened from the history has only the button "Back to Campaigns". |
| EC-038 | After an update of the panel, reload every tab that is still open. An old tab deletes a customer without a request to erase her. |
| EC-038 | Erasing searches the campaigns page by page. Delete one made-up customer on the real database, because the emulator does not check indexes. |
| Owner | Customers who were deleted before EC-045 have no request to erase them, so their names stay in old campaigns. |
| After the build | Many deletions take time: 150 of them needed 23 runs, about 4 hours. Deletions behind a campaign that stays in "preparing" can wait even longer. |
| After the build | A name can stay in a campaign that was confirmed more than 5 minutes after the deletion and then cancelled. A waiting test email of an address that was added again can lose its name. Found only by reading. |
| After the build | One test in `src/modules/sending/send-queue.test.ts`, "with everything together", once took 5.2 seconds on a busy computer. The limit is 5 seconds. Run it again, or make the test smaller, but do not raise the limit. |
| EC-038 | Open Home once on the real database, with a running and a paused campaign, because the emulator does not check indexes. |
| After the build | A daily limit or a business name of the wrong type in the database makes Home fail. Only a change by hand in the Firebase console can cause it. |
| After the build | With 7 or more running campaigns, an old report about the daily limit can make a finish date on Home too late until the next run. A campaign that is resumed exactly between the two searches of Home is missing until Home is opened again. |
| After the build | When the first row of a long list is deleted, the page can jump because the focus moves. |
| EC-038 | Make and restore one backup on the real database, and try the download in Safari, in Firefox and on a phone. |
| Owner | A backup of nearly 40,000 records uses most of the 50,000 free reads of a day. The screen advises one backup a day, but does not enforce it. |
| After the build | A customer record without a link code is missing in a backup without a message. Only a change by hand in the Firebase console can cause such a record. |
| After the build | "Wait 10 minutes before you download it" can appear again during a second download, when the cloud job finished after Settings was opened. It disappears when the download is ready. Found only by reading. |
| After the build | `ARCHITECTURE.md` does not name the folder `src/modules/backup/` yet. |
| Owner | For 1,413 customers at 100 emails a day, the job needs at most 4,684 reads and 644 writes a day. A second connected account can add about 1,600 reads, which is only calculated. Firebase allows 50,000 reads and 20,000 writes a day for free, for the job and the panel together. |
| After the build | The rehearsal in `tests/e2e/rehearsal.spec.ts` runs the job twice a day instead of every 10 minutes, because each database call starts a program there. The unit test `whole-campaign.test.ts` plays all 144 runs of a day. |
| After the build | A customer whose address changed after the backup is there twice after a restore, with the same link code. When the owner then deletes the old address, the customer is also erased from all campaigns, and an email that waits for her is skipped. The screen warns about it. Suggested ticket: merge or safely remove the old address. |
| After the build | When a customer was deleted and added again by hand, nothing connects her old and her new record. |
| After the build | One damaged record makes a whole backup refused when it is restored, and the download does not warn about it. Suggested ticket: check the file right after making it. |
| After the build | When a restore stops and is never continued, saved recipients stay without a campaign, and a deleted customer is not erased there. |
| After the build | After a complete loss, sending does not pause for 24 hours when all restored campaigns have counts of 0. The daily limit could then be passed once. Found only by reading. |
| After the build | When Firestore refuses the whole connection because the free limit is used up, the start page, Groups, Templates, Campaigns and Settings say "Check your internet connection". Home and Customers name the limit, because they also count. It is not known which way the real service answers. |
| Next ticket | Unsubscribing can miss a second address. Steps: a customer changes her address, a backup is made, everything is lost, she is added again under the older address, and the backup is restored. She is then there twice with two link codes. When she unsubscribes with one, the other address still gets emails. Confirmed with a test. When it happened before the restore, both are blocked. |
| Next ticket | A deleted customer can keep her name in an old campaign. Steps: everything is lost, she is added by hand with a new link code, the backup is restored, and then she is deleted. The cloud job erases only entries with the link code of the request. Later backups do not warn about it. Confirmed with a test. |
| Next ticket | The random stories in `src/modules/backup/restore-and-send.test.ts` do not contain the unsubscribe problem above. With more stories or other seeds, "the cloud job emails nobody who unsubscribed" fails until it is fixed. |
| Owner | After a complete loss, only the address says who was deleted. When two people used the same address, a restore can leave out the wrong one, and the deleted customer can come back. The summary counts who is left out. |
| Owner | Restore a backup before adding customers again by hand. Customers who were added first and deleted before the restore are left out. |
| Owner | A backup holds neither the test emails nor always the state of the cloud job, so sending can pause for 24 hours once after a restore. That is safe. |
| EC-038 | The free limit of 20 looked-up documents in one step was counted in the emulator. Restore one backup with pictures and deleted customers on the real database. |
| After the build | Two backups with different histories: when an older one with a request to erase a customer is restored first, and then a newer one in which she was added again, she is left out. |
| After the build | A customer who is there twice shares one link code. When her old address is deleted, a restore after a complete loss leaves out both. |
| After the build | A deletion that is saved between the last look of a restore and the saving itself is not noticed. It needs a second device in that moment. Found only by reading. |
| After the build | Suggest to the project owner that `src/modules/backup/` and `src/modules/contacts/restore-customers.ts` join `criticalCode` in `harness/gates.json`. |
| After the build | The complete `npm run verify:full` passed on 2026-12-30 with the code of EC-046. Repeat it before every new version, because the mutation tests of a single ticket reuse earlier results. |
