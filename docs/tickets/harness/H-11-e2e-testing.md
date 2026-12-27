---
id: H-11
title: Set up E2E and security rules testing
group: D. Quality gates
depends_on: [H-10]
---
# H-11: Set up E2E and security rules testing

## Goal
Test the app in a real browser without contacting Firebase, Gmail or real clients.

## Tasks
1. Set up Playwright for a desktop and a phone screen size.
2. Set up local Firebase emulators for sign-in and Firestore. Check for Java first. If it is missing, use Docker.
3. Use a `demo-` Firebase project ID so the tests cannot reach a real project.
4. Create a fake Gmail that records messages and can imitate daily limits, temporary errors, and a crash after sending.
5. Create a local runner for the cloud worker with a fake clock, so multi-day sends can be tested quickly.
6. Block internet requests from the test browser and the worker, except to local addresses.
7. Create `firestore.rules` that deny everything by default, with tests for them.
8. Add `npm run test:e2e`, `npm run test:rules` and `npm run verify:full`, which runs every gate.
9. Reset the data before each test and save screenshots and traces on failure.

## Acceptance criteria
- [ ] A sample browser test passes on both screen sizes.
- [ ] A signed-out visitor cannot read or write data.
- [ ] A test that tries to contact an outside address fails.
- [ ] The fake Gmail records a message, and nothing real is sent.
- [ ] The fake clock can simulate a send lasting several days.
- [ ] Three runs in a row give the same result.

## How to verify
Run the full suite three times. Then deliberately loosen the security rules and confirm that their tests fail.

## Limit
Emulators and fakes do not prove real Gmail limits or Apps Script behavior. A separate cloud proof covers those.

## Out of scope
Tests for real product screens.
