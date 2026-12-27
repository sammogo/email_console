# Product ticket template

Copy the example below to `docs/tickets/EC-001-short-name.md`, then run `npm run tickets:check`.

- **`requirements`** links to `docs/product/requirements.md`.
- **`critical: true`** is for sending, daily limits, duplicates, consent and unsubscribe. This code needs mutation tests, so keep it in a folder listed under `criticalCode` in `harness/gates.json`.
- **Acceptance criteria** name their test type: `unit`, `e2e` or `rules` (database security rules).
- **Open questions:** write `- [ ] BLOCKING: question` if work cannot start without an answer. The ticket cannot be approved until it is ticked. Write `None.` if there are none.
- Status is not kept here. See `npm run ticket -- list`.

## Example

```markdown
---
id: EC-012
title: Fill in the customer's first name
requirements: [REQ-008]
depends_on: [EC-011]
critical: false
---
# EC-012: Fill in the customer's first name

## Goal
Every email greets the customer by name.

## User story
As the owner, I want `{{firstName}}` replaced with each customer's name, so that emails feel personal.

## Acceptance criteria
- **AC-1** (unit): Given a customer named "Ana", when the text "Hi {{firstName}}" is filled in, then the result is "Hi Ana".
- **AC-2** (unit): Given a customer without a name and the fallback "there", when the same text is filled in, then the result is "Hi there".
- **AC-3** (e2e): Given an open template, when the owner chooses a customer in the preview, then the preview shows that customer's name.

## Test plan
Unit tests for the text function. One browser test for the preview.

## Edge cases
- Names with accents, spaces or HTML characters.
- An unknown field, such as `{{nickname}}`.

## Out of scope
Correcting names that are in all capitals.

## Open questions
None.
```
