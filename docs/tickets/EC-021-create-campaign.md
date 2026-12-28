---
id: EC-021
title: Create a campaign and choose its recipients
requirements: [REQ-011]
depends_on: [EC-012, EC-016, EC-020]
critical: false
---
# EC-021: Create a campaign and choose its recipients

## Goal
The owner makes a campaign draft from a template and a choice of customers.

**Shows the owner:** a new campaign screen with "Everyone", "Groups" and "Selected customers".

## User story
As the owner, I want to choose who gets my announcement, so that it reaches the right customers.

## Acceptance criteria
- **AC-1** (e2e): Given a template and customers, when the owner names a campaign, chooses the template and "Everyone", and saves, then it is listed as "Draft" with the same choices after a reload.
- **AC-2** (e2e): Given two groups that share a customer, when both are chosen, then the shown number counts her once.
- **AC-3** (e2e): Given "Everyone" and the excluded group "Summer guests", when the number is shown, then it leaves out that group.
- **AC-4** (e2e): Given "Selected customers", when the owner searches and ticks 3 people of whom 1 is unsubscribed, then the number is 2 recipients and 1 skipped.
- **AC-5** (e2e): Given a new campaign, when nothing is chosen yet, then no recipient option is preselected and "Review" is disabled.
- **AC-6** (e2e): Given a draft, when the owner deletes it and confirms, then it is no longer listed.
- **AC-7** (rules): Given a visitor who is signed out or not approved, when they read or write `campaigns`, then access is denied.

## Test plan
Browser tests on desktop and phone. Rules tests.

### Notes for the developer
- `campaigns/{id}`: `name`, `status: 'draft'`, `templateId`, `audience` (`everyone`, `groupIds`, `customerIds`, `excludedGroupIds`), `createdBy`, `createdAt`.
- Reuse the selection from EC-012. Work out the number when she asks for it or changes the choice, not on every key press.
- An incomplete draft can be saved. Without a name it is listed as "Untitled campaign", and "Review" stays disabled until the name, template and recipients are filled in. EC-047 relies on this.

## Edge cases
- The chosen template or group was deleted: the draft says so and "Review" is disabled.
- There are no templates or customers yet: link to those screens.
- Up to 1,500 selected customers must fit in one draft (a document can hold 1 MB).

## Out of scope
Creating a template from this screen (EC-047), confirming (EC-024), choosing a start date (REQ-024) and copying a campaign.

## Open questions
- Assumption: a campaign name is only for the owner and never appears in the email.
