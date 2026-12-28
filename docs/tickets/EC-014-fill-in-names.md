---
id: EC-014
title: Fill in the customer's name, with a fallback
requirements: [REQ-008]
depends_on: []
critical: false
---
# EC-014: Fill in the customer's name, with a fallback

## Goal
Text with name fields becomes personal, and never looks broken when a name is missing.

**Shows the owner:** nothing yet. EC-016 and EC-018 use it on screen.

## User story
As the owner, I want each customer's name filled in, so that emails feel personal.

## Acceptance criteria
- **AC-1** (unit): Given the customer "Ana Lopez", when "{{firstName}}, {{lastName}}, {{fullName}}" is filled in, then the result is "Ana, Lopez, Ana Lopez".
- **AC-2** (unit): Given a customer without a first name and the first-name fallback "there", when "Hi {{firstName}}" is filled in, then the result is "Hi there".
- **AC-3** (unit): Given a customer with only the first name "Ana", when "{{fullName}}" is filled in, then the result is "Ana" without extra spaces.
- **AC-4** (unit): Given a customer named "Ana" with the choice "Neutral greeting", when "Hi {{firstName}}" is filled in with the fallback "there", then the result is "Hi there".
- **AC-5** (unit): Given a text with "{{nickname}}" and "{{firstName", when it is checked, then both are reported as unknown or unfinished fields.
- **AC-6** (unit): Given a customer whose first name is "{{lastName}}", when "Hi {{firstName}}" is filled in, then the result is exactly "Hi {{lastName}}".
- **AC-7** (unit): Given the last-name fallback is empty, when "Dear {{lastName}}, hello" is filled in for a customer without one, then the result is "Dear, hello".

## Test plan
Unit tests only. This is plain logic in `src/modules/templates/`.

### Notes for the developer
Return plain text. EC-017 makes it safe for HTML.

## Edge cases
- `{{ firstName }}` with spaces and `{{FIRSTNAME}}` in capitals work too.
- A name of only spaces counts as missing.
- Accents, apostrophes and very long names.
- The same field several times.

## Out of scope
Correcting names written in all capitals, and fields other than the three names.

## Open questions
- Assumption: the standard fallbacks are "there" for first and full name, and empty for the last name. Each template can change them.
