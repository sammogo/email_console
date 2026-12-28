---
id: EC-037
title: Show the next steps on the Home screen
requirements: [REQ-023]
depends_on: [EC-010, EC-015, EC-031, EC-042]
critical: false
---
# EC-037: Show the next steps on the Home screen

## Goal
A first-time owner always knows what to do next, without a manual.

**Shows the owner:** a short checklist until her first campaign, and the current campaign after that.

## User story
As the owner, I want the app to guide me, so that I can send my first announcement without help.

## Acceptance criteria
- **AC-1** (e2e): Given an empty app, when the owner opens Home, then she sees the steps "Enter business details", "Add customers", "Create a template", "Choose the sending account" and "Send a campaign", and the first is marked as next.
- **AC-2** (e2e): Given business details are complete and a customer exists, when she opens Home, then these two steps are ticked and "Create a template" is next.
- **AC-3** (e2e): Given any step, when she presses it, then the screen for that step opens.
- **AC-4** (e2e): Given a running campaign, when she opens Home, then its progress and expected finish date are shown first.
- **AC-5** (unit): Given 1,400 customers, when Home opens, then at most 10 documents are read.
- **AC-6** (e2e): Given every menu screen filled with long names and addresses, when it is opened on a phone, then it does not scroll sideways and every button has a visible name.
- **AC-7** (e2e): Given only a keyboard, when the owner goes from Home to a saved campaign draft, then every step can be reached and the focus is always visible.

## Test plan
Unit test for read counts. Browser tests on desktop and phone.

### Notes for the developer
Work out the steps from the data with queries limited to one result, not from saved ticks. Fix problems that AC-6 and AC-7 find on existing screens.

## Edge cases
- A step becomes open again, such as after deleting all templates.
- Two campaigns are running.

## Out of scope
Videos, tours and new features on other screens.

## Open questions
None.
