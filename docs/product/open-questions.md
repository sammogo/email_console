# Open questions

The business owner needs to answer these. When a question is answered, move it to "Answered" with the date.

| # | Question | Affects | Needed before |
|---|---|---|---|
| Q2 | In which country are the business and its customers, and what do the email rules there require, such as in the footer? | REQ-017 | First real send |
| Q4 | Which business name, mailing address and contact details should appear in emails? | REQ-017 | First real send |
| Q5 | Is it acceptable for a campaign to everyone to take up to 15 days? | REQ-013 | First real send |

## Assumptions to prove
- Apps Script can read and update the Firestore queue without a payment card.
- A Google account that does not own the Firebase project can run its own copy of the script, once it has access to the project.
- The script keeps its access for longer than 7 days once its consent screen is published.
- Gmail may allow about 400 emails a day from Google Apps Script through the Gmail API. Only 100 a day is documented for Apps Script's standard mail service.
- Sent emails, including their pictures, stay in the sender's Gmail and use its free storage.

## Documented by Google
Checked on 2026-12-28. Google can change these.

| Fact | Source |
|---|---|
| The standard mail service can put pictures inside an email (`inlineImages`), with the permission `script.send_mail` | developers.google.com/apps-script/reference/mail/mail-app |
| Free account: 100 recipients a day, 200 KB of HTML and 25 MB of attachments per email, 90 minutes of timers a day, 6 minutes per run | developers.google.com/apps-script/guides/services/quotas |
| A script on a timer runs as the account that created the timer, and can read that account's address with the permission `userinfo.email` | developers.google.com/apps-script/reference/base/session |
| Firebase file storage needs the paid Blaze plan, so it cannot be used | firebase.google.com/docs/storage/faqs-storage-changes-announced-sept-2024 |
| Free Firestore: 50,000 reads, 20,000 writes and 20,000 deletes a day, 1 GiB stored, 10 GiB outbound a month, 1 MiB per document | firebase.google.com/docs/firestore/quotas |

## Answered

| # | Question | Answer from the project owner | Date | Recorded in |
|---|---|---|---|---|
| Q1 | How were the email addresses collected, and is there proof of consent? | "Remove the consent part, we don't need that." The app does not track consent. In the customer file, 1,494 of the 1,496 records are marked "Never subscribed", so the business owner now checks outside the app whether these customers may be emailed. | 2026-12-28 | REQ-005 removed |
| Q3 | Which Gmail account sends the emails? | "This should be configurable on admin panel" | 2026-12-28 | REQ-026 |
| Q6 | Can a customer undo an accidental unsubscribe? | "No" | 2026-12-28 | REQ-016 |
| Q7 | Should deleting a customer also erase her from old campaign records? | "Yes" | 2026-12-28 | REQ-028 |
| Q8 | Are pictures needed in emails? | "Yes" | 2026-12-28 | REQ-027 |
