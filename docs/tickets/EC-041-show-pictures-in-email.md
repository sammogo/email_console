---
id: EC-041
title: Show the pictures in the finished email and preview
requirements: [REQ-009, REQ-027]
depends_on: [EC-018, EC-040]
critical: true
---
# EC-041: Show the pictures in the finished email and preview

## Goal
The finished email contains the pictures themselves, and the preview shows them as customers will see them.

**Shows the owner:** her photos in the preview.

## User story
As the owner, I want to see the photos in the preview, so that I know how the email looks.

## Acceptance criteria
- **AC-1** (unit): Given a template with 2 pictures, when the email is built, then the HTML shows them in their order and position through `cid:` links, and the email carries exactly those 2 pictures.
- **AC-2** (unit): Given the description `"Rose" <cream>`, when the email is built, then the HTML shows it as the picture's description without changing the page.
- **AC-3** (unit): Given a template with pictures, when the email is built, then the plain-text version contains each description.
- **AC-4** (unit): Given a picture that is missing or empty, when the email is built, then it fails and returns no email.
- **AC-5** (unit): Given a template without pictures, when the email is built, then the result equals the one from EC-017.
- **AC-6** (e2e): Given a template with a picture, when the preview opens in phone and computer width, then the picture is visible, not wider than the email, and nothing is loaded from the internet.

## Test plan
Unit tests that compare exact results. A browser test for the preview.

### Notes for the developer
- Extend the function from EC-017 in `src/modules/sending/`, and add `pictures` to `EmailMessage` and `FakeGmail`.
- Email programs do not show `data:` pictures reliably, so the email uses `cid:`. The preview replaces these with local data inside its sandboxed frame.

## Edge cases
- An email program that hides pictures shows the descriptions.
- Unsaved pictures in the editor are shown in the preview too.
- An email with only pictures and no text stays refused (EC-016).

## Out of scope
Sending the pictures from the cloud job (EC-044).

## Open questions
None.
