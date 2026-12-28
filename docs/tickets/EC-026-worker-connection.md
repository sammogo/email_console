---
id: EC-026
title: Connect the cloud job to the queue and Gmail
requirements: [REQ-013, REQ-021, REQ-022]
depends_on: [EC-024]
critical: true
---
# EC-026: Connect the cloud job to the queue and Gmail

## Goal
The cloud job can read and update the queue and hand an email to Gmail, using only what Google Apps Script offers. It does not send campaigns yet.

**Shows the owner:** nothing on screen. This is the base for EC-027.

## User story
As the owner, I want sending to run in the cloud, so that my computer can be off.

## Acceptance criteria
- **AC-1** (unit): Given the job runs, when it calls Firestore, then the request goes to the project in the script property `PROJECT_ID` and carries the token from `ScriptApp.getOAuthToken()`.
- **AC-2** (unit): Given a record that another run changed after it was read, when the job updates it, then the update is refused and reported as "changed meanwhile".
- **AC-3** (unit): Given another run holds the script lock, when the job starts, then it ends at once without reading the queue or sending.
- **AC-4** (unit): Given `PROJECT_ID` or `SITE_URL` is missing, when the job starts, then it stops with a message that names the missing property.
- **AC-5** (unit): Given Gmail reports the daily limit, an invalid address or an unknown problem, when an email is handed over, then the result is "limit reached", "failed" or "uncertain" in that order.
- **AC-6** (unit): Given any error that contains an address, a name or the access token, when it is logged, then the log contains none of them.
- **AC-7** (e2e): Given the built file `dist/worker/Code.js` with only Apps Script features, when `runQueue` runs against the local Firestore with an empty queue, then it ends without an error and sends nothing.

## Test plan
Unit tests with fakes for `UrlFetchApp`, `ScriptApp`, `LockService`, `PropertiesService` and `MailApp`. For AC-7, load the built file with `harness/lib/worker-simulator.ts` and connect a stand-in for `UrlFetchApp` to the emulator.

### Notes for the developer
- The connections go in `src/adapters/apps-script/` and run step by step, without promises. The worker must not include the Firebase package.
- Use the Firestore REST calls `runQuery`, `batchGet` and `commit`, with a check on the update time.
- Send with `MailApp`, because its limit is documented. Only messages known to mean "not sent" may count as limit, temporary or failed. Everything else is uncertain. Put this decision in `src/modules/sending/`, which has mutation tests, and let the adapter only call it.
- Add `src/worker/appsscript.json` with the same permissions as in EC-001. The project ID and site address are never in the repository.
- `harness/bin/build-worker.ts` offers only `runQueue`. The owner creates the timer by hand in EC-038.

## Edge cases
- Firestore answers with "too many requests" or a server error.
- An empty or damaged answer.
- The lock is released when a run crashes.
- The lock only works inside one copy of the script. Copies of other accounts are kept apart by the check in AC-2 (EC-043).

## Out of scope
Choosing and sending emails (EC-027), sending accounts (EC-043), pictures (EC-044), and the Gmail API with a higher limit.

## Open questions
- Assumption to verify in EC-001: this way of signing in works with real accounts. If it does not, only this ticket's connection changes.
