---
id: EC-012
title: Add or remove many customers in a group at once
requirements: [REQ-006]
depends_on: [EC-007, EC-011]
critical: false
---
# EC-012: Add or remove many customers in a group at once

## Goal
The owner can fill a group in a minute instead of opening each customer.

**Shows the owner:** checkboxes in the customer list and an "Add to group" button.

## User story
As the owner, I want to select many customers and add them to a group, so that organizing my list is quick.

## Acceptance criteria
- **AC-1** (e2e): Given 5 customers, when the owner selects 3 and adds them to "Loyal customers", then the group shows 3 customers.
- **AC-2** (e2e): Given a group with 3 customers, when the owner selects 2 and removes them from it, then the group shows 1 and all customers still exist.
- **AC-3** (e2e): Given 2 selected customers, when the owner searches for another name and selects a third, then 3 are selected.
- **AC-4** (unit): Given 2 of 3 selected customers are already in the group, when all 3 are added, then only 1 customer is written and each is in the group once.
- **AC-5** (unit): Given 1,200 selected customers, when they are added, then they are saved in steps of at most 500 writes.
- **AC-6** (unit): Given the second step fails, when the action ends, then the message says how many were changed and the rest stay selected.

## Test plan
Unit tests for the steps and failures. Browser tests on desktop and phone.

### Notes for the developer
Make the selection reusable. EC-021 uses it too. "Select all" selects the customers shown. "Select all customers" is a separate, clearly named choice that reads everyone once.

## Edge cases
- Nothing is selected: the buttons are disabled.
- A selected customer or the group was deleted on another device.
- Leaving the page clears the selection.

## Out of scope
Choosing customers by purchase history, which the app does not know.

## Open questions
None.
