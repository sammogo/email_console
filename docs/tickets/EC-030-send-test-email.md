---
id: EC-030
title: Send a test email only to herself
requirements: [REQ-009, REQ-026, REQ-027]
depends_on: [EC-018, EC-025, EC-043, EC-044]
critical: true
---
# EC-030: Send a test email only to herself

## Goal
The owner can receive a template in her own inbox, and a test can never reach a customer.

**Shows the owner:** a "Send me a test" button in the preview.

## User story
As the owner, I want to see the email in my own inbox, so that I am sure it looks right.

## Acceptance criteria
- **AC-1** (e2e): Given an open preview, when the owner presses "Send me a test", then she sees her own address and "It arrives in about 10 minutes", and there is no field for another address.
- **AC-2** (rules): Given an approved account, when it requests a test for an address other than its own, then the write is denied.
- **AC-3** (unit): Given a requested test, when the job runs, then the chosen sending account sends one email to the owner, with "[Test]" before the subject, the name of the previewed customer and the template's pictures.
- **AC-4** (unit): Given a test email, when its unsubscribe link is read, then it has the code "test" and not the code of a customer.
- **AC-5** (unit): Given a crash after a test was sent, when the job runs again, then it is not sent again and is shown as "uncertain".
- **AC-6** (unit): Given a test and a running campaign, when the job runs, then the test is sent first and counts toward the daily limit.
- **AC-7** (unit): Given incomplete business details or no chosen sending account, when a test is requested, then it is refused and the cause is named.

## Test plan
Unit tests with the fakes. Rules tests for the address. A browser test for the button and its status.

### Notes for the developer
`testEmails/{id}`: `to`, the content of the template at that moment, the previewed names, `customerId` (so that EC-045 can erase her), `status`, `requestedAt`. The pictures are copied to `testEmails/{id}/pictures/{1..3}` with the rules from EC-040, and the job deletes them when the test has its final status. Reuse the sending steps from EC-027 and the limit from EC-029. The preview shows "Waiting", "Sent", "Failed" or "Uncertain".

## Edge cases
- The daily limit is reached: say that the test arrives when sending continues.
- The button is pressed twice: only one test for the same content is waiting.
- The template is deleted after the request: the test is still sent.

## Out of scope
Sending a test to a colleague.

## Open questions
- Assumption: "herself" is the Google account that is signed in to the panel. It can differ from the sending account.
