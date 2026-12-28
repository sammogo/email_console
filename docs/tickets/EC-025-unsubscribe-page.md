---
id: EC-025
title: Let customers unsubscribe without signing in
requirements: [REQ-016, REQ-022]
depends_on: [EC-006]
critical: true
---
# EC-025: Let customers unsubscribe without signing in

## Goal
A customer can stop all campaigns with one press, without an account and without exposing any data.

**Shows the owner:** the page her customers see after pressing "Unsubscribe".

## User story
As a customer, I want to unsubscribe easily, so that I get no more announcements.

## Acceptance criteria
- **AC-1** (e2e): Given a valid link, when it is only opened, then the page shows an "Unsubscribe" button with the sentence "This cannot be undone", and nothing is saved.
- **AC-2** (e2e): Given a valid link, when the customer presses "Unsubscribe", then the page says "You are unsubscribed" and the request is saved.
- **AC-3** (e2e): Given a customer who already unsubscribed, when she opens the link again, then the page says that she is already unsubscribed.
- **AC-4** (rules): Given a visitor who is signed out, when they save a request for a code that does not exist, or with extra fields or a date other than the server time, then the write is denied.
- **AC-5** (rules): Given a visitor who is signed out, when they try to list requests, change or delete one, or read `customers`, `unsubscribeLinks` or `suppressions`, then access is denied.
- **AC-6** (e2e): Given a link without a code or with a wrong code, when the button is pressed or the page opens, then it says that the link does not work and to reply to the email instead, and shows no customer data.
- **AC-7** (e2e): Given no connection, when the button is pressed, then the page says that it did not work, does not say "unsubscribed", and offers to try again.

## Test plan
Rules tests for the public access. Browser tests on desktop and phone.

### Notes for the developer
- The link is `/unsubscribe#<code>`. A saved request is `unsubscribes/{code}` with only `at` (server time) and `applied: false`.
- A visitor may read one `unsubscribes/{code}` if she knows the code. It holds no personal data. Everything else stays closed.
- The rules check that `unsubscribeLinks/{code}` exists. The cloud job applies the request in EC-028.
- The code `test` shows "This is a test link. Nobody was unsubscribed." EC-030 uses it.

## Edge cases
- The email program or a virus scanner opens the link: nothing happens.
- The customer was deleted, but her old link must still work.
- The button is pressed twice.
- Extra characters added to the link by an email program.

## Out of scope
Choosing topics, asking for a reason, and subscribing again.

## Open questions
None.
