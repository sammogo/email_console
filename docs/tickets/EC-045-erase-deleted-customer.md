---
id: EC-045
title: Erase a deleted customer from campaign records
requirements: [REQ-016, REQ-022, REQ-028]
depends_on: [EC-007, EC-030, EC-032]
critical: true
---
# EC-045: Erase a deleted customer from campaign records

## Goal
After a customer is deleted, her name and address disappear from all campaign and test records. The totals stay correct, and an unsubscribe is never lost.

**Shows the owner:** "Deleted customer" instead of a name in old campaigns.

## User story
As the owner, I want a deleted customer to be really gone, so that I respect her privacy.

## Acceptance criteria
- **AC-1** (unit): Given a customer, when the owner deletes her, then the customer is removed and an erase request without name or address is saved in one step.
- **AC-2** (unit): Given she was sent, failed, uncertain or skipped in earlier campaigns, when the job runs, then those entries have no name or address, and their status and all totals are unchanged.
- **AC-3** (unit): Given she is waiting in a running or paused campaign, when the job runs, then she gets no email, is "skipped" as "Customer deleted" without name or address, and the numbers still add up to the total.
- **AC-4** (unit): Given an email to her is being sent, when the job finds the request, then that entry is not touched until it is sent, failed or uncertain, and is erased after that.
- **AC-5** (unit): Given erasing stops halfway or two copies of the job do it at once, when the job runs again, then everything is erased and each total changed at most once.
- **AC-6** (unit): Given the same address was added again after the deletion and is waiting in a new campaign, when the old request is applied, then the new customer's entry is unchanged.
- **AC-7** (rules): Given a visitor who is signed out, or an approved account that changes or deletes an existing request, when they access `erasures`, then access is denied.
- **AC-8** (e2e): Given a customer in a finished campaign, when the owner deletes her and the job runs, then the dialog has explained the effect, and the campaign shows "Deleted customer" and the same totals.

## Test plan
Unit tests that stop after any step. Rules tests. A browser test with the built job.

### Notes for the developer
- `erasures/{linkCode}`: `customerId`, `requestedAt`, `done`. The entry stays, because EC-046 needs it.
- The cloud job erases, so the campaign records stay closed to browsers (EC-024). A browser change could also collide with an email that is being sent, and make a sent email look uncertain.
- Every connected account may apply requests, as with unsubscribes (EC-043).
- Find entries by customer ID in each campaign, for every ID in `unsubscribeLinks/{code}`, so that earlier addresses are covered. Only erase entries with the same link code. This is what makes AC-6 work.
- Test records with her customer ID lose the previewed name.
- Delete leftover entries of a stopped confirmation. A request stays open while any campaign is being prepared.
- Keep `suppressions` and `unsubscribeLinks`. They hold no name or address.
- Dialog text: "Her name and address are also removed from past campaigns, usually within 10 minutes. This cannot be undone. Emails in your Gmail and backup files you already downloaded still contain them."

## Edge cases
- She presses the unsubscribe link in an old email after the deletion: it still works.
- No account is connected or responding: the request waits, and the panel says so.
- The deleted customer was selected by hand in a draft: she is ignored (EC-020).

## Out of scope
Removing emails from the owner's Gmail, and changing backup files that were already downloaded.

## Open questions
None.
