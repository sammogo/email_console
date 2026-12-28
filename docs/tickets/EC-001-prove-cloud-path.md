---
id: EC-001
title: Prove the free cloud path with real accounts (owner, by hand)
requirements: [REQ-013, REQ-021, REQ-026, REQ-027]
depends_on: []
critical: true
---
# EC-001: Prove the free cloud path with real accounts (owner, by hand)

> **`/build` cannot complete this ticket.** It needs real Google accounts and sends real emails, which agents may not do. The project owner follows the steps below. No other code ticket waits for it. Leave it as a draft in the tracker.

## Goal
We know early whether Google Apps Script can read and update Firestore and send an email with a picture through Gmail, on a timer, without a payment card.

**Shows the owner:** one small email a day arrives in her own inbox while her computer is off.

## User story
As the project owner, I want the riskiest assumption tested first, so that we do not build on something that does not work.

## Acceptance criteria
The person doing the steps checks these by hand. They are marked `e2e` because they cover the whole real path.

- **AC-1** (e2e): Given a new Firebase project on the Spark plan, when all steps below are finished, then no Google screen has required a payment card.
- **AC-2** (e2e): Given the proof script and the number `count` in Firestore, when `proof` runs once, then `count` is 1 higher and exactly one email arrives in the inbox of the account that runs the script.
- **AC-3** (e2e): Given that email, when it is opened in Gmail on a phone, then a light red square is visible inside it without pressing "show pictures".
- **AC-4** (e2e): Given a run that was started by the timer, when `proof/job` is opened in Firestore, then `sender` is the address of the account that created the timer.
- **AC-5** (e2e): Given a daily timer and a computer that is off, when 9 days have passed, then an email has arrived every day without a new sign-in.
- **AC-6** (e2e): Given a finished run, when its log is opened, then it shows the remaining daily email quota, and that number is written in `docs/product/open-questions.md`.
- **AC-7** (e2e): Given a second Gmail account that does not own the Firebase project, when it gets access and runs its own copy, then AC-2 is true for that account too.

## Test plan
By hand, with real accounts. The script can only write to the account that runs it. No customer address is used.

### Steps for the owner
Any Gmail account that you control is fine. The account that sends real campaigns is chosen later in the admin panel (EC-042). Google may have renamed some buttons. If a screen asks for a payment card, stop and report it.

1. Sign in to a Gmail account that you control.
2. At `console.firebase.google.com`, create a project on the free **Spark** plan. Turn off Analytics. Write down the **project ID** and **project number** from Project settings.
3. Open **Firestore Database** and create a database in **production mode**.
4. Create the collection `proof` with the document `job` and a field `count`, type **number**, value `0`.
5. At `console.cloud.google.com`, choose the same project and set up the **OAuth consent screen**: any app name, audience **External**. Then **publish** it ("In production"). In "Testing" mode, access may end after 7 days, which is why AC-5 waits 9 days.
6. At `script.google.com`, create a project. In **Project settings**, change the Google Cloud project to the **project number** from step 2, and turn on "Show appsscript.json".
7. Add the **Script property** `PROJECT_ID` (from step 2).
8. Replace `appsscript.json` and `Code.gs` with the two files below.
9. Run `proof` once and allow access. A warning about an unverified app is expected, because it is your own script.
10. In **Triggers**, add one for `proof`: time-driven, day timer. Turn the computer off overnight.
11. For AC-7: in the Firebase project settings under **Users and permissions**, add a second account that you control as **Editor**. Repeat steps 6 to 9 while signed in as that account. Write down whether this worked, because real sending accounts are connected the same way.
12. After 9 days, check **Executions**, then delete the triggers and the `proof` collection.

`appsscript.json`:

```json
{
  "timeZone": "Etc/UTC",
  "runtimeVersion": "V8",
  "exceptionLogging": "STACKDRIVER",
  "oauthScopes": [
    "https://www.googleapis.com/auth/datastore",
    "https://www.googleapis.com/auth/script.external_request",
    "https://www.googleapis.com/auth/script.send_mail",
    "https://www.googleapis.com/auth/userinfo.email"
  ]
}
```

`Code.gs`:

```js
function proof() {
  var me = Session.getEffectiveUser().getEmail();
  if (!me) throw new Error('The script cannot read its own address.');
  var url =
    'https://firestore.googleapis.com/v1/projects/' +
    PropertiesService.getScriptProperties().getProperty('PROJECT_ID') +
    '/databases/(default)/documents/proof/job';
  var headers = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };

  var read = UrlFetchApp.fetch(url, { headers: headers, muteHttpExceptions: true });
  if (read.getResponseCode() !== 200) throw new Error('Read failed: ' + read.getContentText());
  var count = Number(JSON.parse(read.getContentText()).fields.count.integerValue);
  if (count >= 20) return;

  var fields = { count: { integerValue: String(count + 1) }, sender: { stringValue: me } };
  var write = UrlFetchApp.fetch(url + '?updateMask.fieldPaths=count&updateMask.fieldPaths=sender', {
    method: 'patch',
    headers: headers,
    contentType: 'application/json',
    payload: JSON.stringify({ fields: fields }),
    muteHttpExceptions: true,
  });
  if (write.getResponseCode() !== 200) throw new Error('Write failed: ' + write.getContentText());

  // One light red pixel, shown as a square.
  var picture =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  MailApp.sendEmail({
    to: me,
    subject: 'Proof ' + (count + 1),
    body: 'It works.',
    htmlBody: '<p>It works.</p><img src="cid:square" alt="Red square" width="100" height="100">',
    inlineImages: { square: Utilities.newBlob(Utilities.base64Decode(picture), 'image/png', 'square.png') },
  });
  console.log('Count ' + (count + 1) + ', emails left today: ' + MailApp.getRemainingDailyQuota());
}
```

## Edge cases
- The script gets "permission denied": the Google Cloud project number is wrong, or the account has no access to the project.
- The timer stops after 7 days: the consent screen is still in "Testing".
- The email lands in spam: note it, because it affects real campaigns too.
- It does not work at all: stop and look at the backup in `docs/decisions/0001-free-cloud.md`.

## Out of scope
The real worker, customer data, choosing the real sending account, and testing more than 100 emails a day.

## Open questions
- [ ] BLOCKING: have the manual steps above been finished with real accounts? This is not a decision that is missing. It keeps the ticket from being approved for `/build`, which cannot do these steps.
