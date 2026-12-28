---
id: EC-016
title: Create, edit, copy and delete templates
requirements: [REQ-007, REQ-008]
depends_on: [EC-003, EC-014]
critical: false
---
# EC-016: Create, edit, copy and delete templates

## Goal
The owner keeps several templates and chooses one for each campaign.

**Shows the owner:** a Templates screen with a simple editor.

## User story
As the owner, I want several templates, so that I do not start from nothing each time.

## Acceptance criteria
- **AC-1** (e2e): Given no templates, when the owner creates "Spring news" with a subject and text, then it is listed and has the same content after a reload.
- **AC-2** (e2e): Given the template "Spring news", when she copies it and changes the copy, then "Spring news" is unchanged and the copy is called "Spring news (copy)".
- **AC-3** (e2e): Given a template, when she deletes it and confirms, then it is no longer listed.
- **AC-4** (e2e): Given the cursor is in the text, when she presses "First name", then `{{firstName}}` is inserted at the cursor.
- **AC-5** (unit): Given an empty name, subject or text, an unknown field such as "{{nickname}}", or a button address that does not start with "https://", when she saves, then it is refused and the problem is named.
- **AC-6** (e2e): Given unsaved changes, when she leaves the editor, then she is asked whether to discard them.
- **AC-7** (rules): Given a visitor who is signed out or not approved, when they read or write `templates`, then access is denied.

## Test plan
Unit tests for the checks. Rules tests. Browser tests on desktop and phone.

### Notes for the developer
`templates/{id}`: `name`, `subject`, `heading`, `text`, `buttonLabel`, `buttonUrl`, `fallbacks`, `updatedAt`. The text is plain text, where a blank line starts a new paragraph. The three fallbacks from EC-014 can be changed here.

## Edge cases
- A button label without an address, or an address without a label.
- A text pasted from a word processor becomes plain text.
- A template is edited on two devices: the last save wins.

## Out of scope
Colors and free page design. Pictures (EC-040), preview (EC-018) and starter templates (EC-019).

## Open questions
- Assumption: a subject has up to 150 characters and a text up to 10,000.
