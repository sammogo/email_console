---
id: EC-024
title: Confirm a campaign and freeze its content and recipients
requirements: [REQ-007, REQ-011, REQ-014, REQ-022]
depends_on: [EC-017, EC-023]
critical: true
---
# EC-024: Confirm a campaign and freeze its content and recipients

## Goal
After confirming, the campaign waits in the cloud with a fixed email and a fixed list, one entry per customer.

**Shows the owner:** the campaign changes from "Draft" to "Sending", with the number of waiting emails.

## User story
As the owner, I want the confirmed campaign to stay as I approved it, so that later changes cannot cause surprises.

## Acceptance criteria
- **AC-1** (e2e): Given a review with 3 recipients, when the owner confirms, then the campaign shows "Sending" and "3 waiting".
- **AC-2** (unit): Given a confirmed campaign, when its template, the business details, a group or a customer's name changes, then the saved email and list are unchanged.
- **AC-3** (unit): Given saving 1,400 recipients stops halfway, when the cloud job looks for work, then it finds nothing, and the campaign is a draft again when the owner returns.
- **AC-4** (unit): Given leftovers from a stopped attempt, when the owner reviews and confirms again, then the saved list equals the new review exactly.
- **AC-5** (unit): Given the same draft is confirmed on two devices or by a double press, when both are processed, then one succeeds, the other gets a message, and each customer has one entry.
- **AC-6** (rules): Given a campaign that is no longer a draft or being prepared, when an approved account tries to change its email, recipients or counters or to delete it, then the write is denied.
- **AC-7** (rules): Given a visitor who is signed out or not approved, when they read or write a campaign's recipients, then access is denied.

## Test plan
Unit tests with a fake store that stops after any step. Rules tests for every status change. One browser test.

### Notes for the developer
- Status: `draft` → `preparing` → `running`. The cloud job only uses `running`. EC-032 adds `paused` and `cancelled`, and the cloud job sets `finished`.
- Copy the template and business details into the campaign, with `confirmedBy`, `confirmedAt` and `counts` (`total`, `sent`, `failed`, `uncertain`, `skipped`).
- `campaigns/{id}/recipients/{customerId}`: `email`, `firstName`, `lastName`, `neutralGreeting`, `linkCode`, `status: 'waiting'`, `attempts: 0`. Using the customer ID as the document ID makes a second entry impossible.
- Save in groups of at most 500 writes, and set `running` last.
- EC-044 adds copying the pictures. Leave one clear place for it before `running` is set.
- Browsers never change recipients after confirming. Even erasing a deleted customer is done by the cloud job (EC-045).
- Give each attempt its own ID. A stopped attempt returns to `draft` after 5 minutes without progress, and an old attempt that wakes up later may no longer write or set `running`.

## Edge cases
- The free daily write limit is reached while preparing: explain it, and nothing is sent.
- The review became too old (EC-023, AC-5).
- The connection is lost during the last step: reload the status before showing a result.

## Out of scope
Copying pictures (EC-044) and sending the emails (EC-027).

## Open questions
None.
