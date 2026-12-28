---
id: EC-003
title: Menu and clear messages on phone and computer
requirements: [REQ-021, REQ-022, REQ-023]
depends_on: [EC-002]
critical: false
---
# EC-003: Menu and clear messages on phone and computer

## Goal
The owner can move between screens on any device and always understands what went wrong.

**Shows the owner:** a menu with Home, Customers, Groups, Templates, Campaigns and Settings.

## User story
As the owner, I want a simple menu and plain messages, so that I never need technical help to continue.

## Acceptance criteria
- **AC-1** (e2e): Given a signed-in owner on a phone or a computer, when she opens each menu item, then its heading is visible and the page does not scroll sideways.
- **AC-2** (e2e): Given an open screen, when she reloads the page or uses the Back button, then the expected screen appears.
- **AC-3** (e2e): Given a phone, when the menu is shown, then every menu item is at least 44 pixels high.
- **AC-4** (unit): Given Firebase reports that a free limit is used up, when the message is shown, then it says "Today's free limit is used up. Please try again tomorrow. Nothing was charged."
- **AC-5** (unit): Given an error for no connection, no permission or an unknown cause, when the message is shown, then each has its own plain sentence with a next step and no error code.
- **AC-6** (unit): Given an error that contains `ana@example.com`, when it is handled, then neither the message nor the browser console contains that address.

## Test plan
Unit tests for turning errors into messages. Browser tests for the menu, on the desktop and phone projects.

### Notes for the developer
Provide shared parts that later screens reuse: page heading, message, loading state, empty state and a confirmation dialog that works with the keyboard. Screens without content yet show "Coming soon". The free limits are listed in `docs/product/open-questions.md`.

## Edge cases
- An unknown web address inside the panel shows a link back to Home.
- A button is pressed twice while saving.
- Large text settings on a phone.

## Out of scope
Colors and logo of the shop, dark mode, and languages other than English.

## Open questions
- Assumption: the panel is in English.
