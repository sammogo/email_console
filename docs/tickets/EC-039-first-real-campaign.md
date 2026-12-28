---
id: EC-039
title: Send the first real campaign (owner, by hand)
requirements: [REQ-011, REQ-013, REQ-017]
depends_on: [EC-038]
critical: true
---
# EC-039: Send the first real campaign (owner, by hand)

> **`/build` cannot complete this ticket.** It sends real emails to real customers, which agents may not do. The business owner and project owner follow the steps below. Leave it as a draft in the tracker.

## Goal
The first real announcement goes to a small group before anything larger is sent. This limits mistakes and protects the Gmail account.

**Shows the owner:** her first real campaign, finished without problems.

## User story
As the business owner, I want to start small, so that a mistake affects only a few customers.

## Acceptance criteria
The person doing the steps checks these by hand. They are marked `e2e` because they cover the whole real path.

- **AC-1** (e2e): Given the real customer file, when it is imported, then the summary matches the expected totals in `docs/product/requirements.md` and every conflict was decided.
- **AC-2** (e2e): Given the import is finished, when the owner reviews a campaign to everyone without confirming it, then recipients plus skipped equals the number of customers, and every unsubscribed or bounced customer is skipped.
- **AC-3** (e2e): Given a group of 10 to 20 customers, when the campaign is confirmed, then the panel shows it as finished with no uncertain emails, or explains each one.
- **AC-4** (e2e): Given the finished campaign, when the owner checks the sending account's inbox for returned emails, then she marks those addresses as bounced.
- **AC-5** (e2e): Given the first campaign had no complaints for 3 days, when the owner decides to continue, then she sends to a larger group.

## Test plan
By hand, in small steps: first 10 to 20 customers, then a larger group, then everyone.

### Steps for the owner
1. Answer Q2 and Q4. Enter the business details in Settings, and check that the right sending account is chosen.
2. Import the real file and resolve the conflicts. Never copy the file into the project folder.
3. Download a backup and keep it in a safe place.
4. Create a group with 10 to 20 customers.
5. Send yourself a test email. Check the name, footer and unsubscribe link.
6. Send the campaign to the small group, and check AC-3 to AC-5.

## Edge cases
- Emails arrive in spam: stop, and do not send to more people yet.
- Google limits the account: pause the campaign and wait for a day.
- A customer replies "stop": use "Unsubscribe" on her page. This cannot be undone.
- Pictures fill the sender's Gmail: a campaign with 3 pictures to everyone may use about 0.6 GB. Check the free space first, and delete old sent campaign emails when it runs low.

## Out of scope
Deciding who may be emailed. The business owner checks this outside the app (Q1 under "Answered" in `docs/product/open-questions.md`).

## Open questions
- [ ] BLOCKING: Q2. In which country are the business and its customers, and what must the footer contain there? Recommendation: check that country's email rules before the first campaign.
- [ ] BLOCKING: Q4. Which business name, mailing address and contact details appear in emails? Recommendation: the shop's public details, not a private home address.
