---
id: EC-004
title: Add a customer and see the customer list
requirements: [REQ-003, REQ-004, REQ-022]
depends_on: [EC-003]
critical: true
---
# EC-004: Add a customer and see the customer list

## Goal
The owner can add customers by hand, and one email address can never belong to two customers.

**Shows the owner:** a customer list that she can add to.

## User story
As the owner, I want to add a customer and see her in the list, so that I can keep my list up to date.

## Acceptance criteria
- **AC-1** (unit): Given the address " Ana@Example.COM ", when it is cleaned, then the result is "ana@example.com" and its customer ID equals that of "ana@example.com".
- **AC-2** (unit): Given "ana", "ana@", "ana@example", "a b@example.com" and an empty text, when each is checked, then each is refused as an invalid address.
- **AC-3** (rules): Given an approved account, when it saves a customer whose document ID is not the SHA-256 value of the lower-case address in it, then the write is denied.
- **AC-4** (rules): Given a visitor who is signed out or not approved, when they read or list `customers` or `unsubscribeLinks`, then access is denied.
- **AC-5** (unit): Given a new customer, when she is saved, then she and an `unsubscribeLinks` entry with a random code of at least 128 bits are saved in one step.
- **AC-6** (e2e): Given a customer with the address "ana@example.com", when the owner adds "ANA@example.com", then no second customer is created and she sees a link to the existing one.
- **AC-7** (unit): Given 1,400 customers, when the list opens, then at most 50 customers are read, the total is shown, and "Show more" reads the next 50.

## Test plan
Unit tests with a fake store that counts reads. Rules tests for IDs and access. A browser test for adding.

### Notes for the developer
- `customers/{id}`: `email` (lower-case), `firstName`, `lastName`, `linkCode`, `createdAt`. `unsubscribeLinks/{code}`: `customerIds` (list).
- The rules language can calculate SHA-256, so the database itself guarantees one customer per address.
- Put cleaning, checking and the ID rule in `src/modules/suppression/`. The do-not-send list and "once per campaign" rely on them, and that folder has mutation tests.
- The random generator and SHA-256 are passed in.
- Use a count query for the total, not a full read.

## Edge cases
- Both names are empty: allowed, only the address is required.
- Names with accents, apostrophes or HTML characters are shown as typed.
- Two devices add the same address at the same moment.
- An empty list explains how to add or import customers.

## Out of scope
Editing, deleting, searching (EC-007) and importing (EC-008 to EC-010).

## Open questions
- Assumption: names may have up to 100 characters and addresses up to 254.
- Assumption: `ana+shop@example.com` and `ana@example.com` are different addresses.
