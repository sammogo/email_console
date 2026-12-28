---
id: EC-011
title: Create groups and put a customer in them
requirements: [REQ-006]
depends_on: [EC-004]
critical: false
---
# EC-011: Create groups and put a customer in them

## Goal
The owner can organize customers in groups, such as "Loyal customers".

**Shows the owner:** a Groups screen with sizes, and group choices on each customer.

## User story
As the owner, I want to put customers in groups, so that I can write to the right people.

## Acceptance criteria
- **AC-1** (e2e): Given no groups, when the owner creates "Loyal customers", then it is listed with 0 customers.
- **AC-2** (e2e): Given the groups "Loyal customers" and "Summer guests", when the owner puts Ana in both, then her page shows both and each group shows 1 customer.
- **AC-3** (e2e): Given a group with 1 customer, when the owner renames it, then the new name appears on the group and on the customer.
- **AC-4** (unit): Given the group "Loyal customers", when the owner creates or renames another to " loyal CUSTOMERS ", then it is refused because the name is taken.
- **AC-5** (e2e): Given a group with 2 customers, when the owner deletes it and confirms, then both customers still exist without that group.
- **AC-6** (unit): Given deleting a group stops halfway, when the owner deletes it again, then no customer keeps the group.
- **AC-7** (rules): Given a visitor who is signed out or not approved, when they read or write `groups`, then access is denied.

## Test plan
Unit tests for names and deletion. Rules tests. Browser tests for the screens.

### Notes for the developer
- `groups/{id}`: `name`. Customers store `groupIds` (a list), so that a rename changes one document.
- Get group sizes with count queries, not by reading customers.
- A group page lists its customers 50 at a time.

## Edge cases
- An empty name, or a name with more than 60 characters.
- A customer still has the ID of a group that no longer exists: ignore it.
- Deleting a group with more than 500 customers needs several steps.

## Out of scope
Adding many customers at once (EC-012), and groups that fill themselves.

## Open questions
- Assumption: a group name has 1 to 60 characters.
- Assumption: no groups are created in advance.
