# Open questions

The business owner needs to answer these. When a question is answered, move it to "Answered" with the date.

| # | Question | Affects | Needed before |
|---|---|---|---|
| Q1 | How were the email addresses collected, and is there proof of consent or a last purchase date? | REQ-005, REQ-011 | First real send |
| Q2 | Where are the business and its customers located? | REQ-005, REQ-017 | First real send |
| Q3 | Is the sender a free Gmail or a paid Google Workspace account, and is it her main inbox? | REQ-013 | Cloud proof |
| Q4 | Which business name, mailing address and contact details should appear in emails? | REQ-017 | First real send |
| Q5 | Is it acceptable for a campaign to everyone to take up to 15 days? | REQ-013 | Cloud proof |

## Assumptions to prove
- Gmail may allow about 400 emails a day from Google Apps Script through the Gmail API. Only 100 a day is documented for Apps Script's standard mail service.
- Apps Script can read and update the Firestore queue without a payment card.

## Answered
None yet.
