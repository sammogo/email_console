---
id: EC-017
title: Build the finished email with footer and unsubscribe link
requirements: [REQ-008, REQ-016, REQ-017]
depends_on: [EC-014, EC-015, EC-016]
critical: true
---
# EC-017: Build the finished email with footer and unsubscribe link

## Goal
One function turns a template, a customer and the business details into the exact email that is sent. Preview, test and campaign all use it.

**Shows the owner:** nothing yet. EC-018 shows the result.

## User story
As the owner, I want every email to be complete and correct, so that it looks professional and follows the rules.

## Acceptance criteria
- **AC-1** (unit): Given a template, a customer named "Ana" and complete business details, when the email is built, then it has the filled-in subject, heading, text and button.
- **AC-2** (unit): Given any template, when the email is built, then the HTML and the plain-text version both end with the business name, mailing address, contact and unsubscribe link.
- **AC-3** (unit): Given the site address "https://shop.example.com" and the code "abc", when the email is built, then its unsubscribe link is "https://shop.example.com/unsubscribe#abc".
- **AC-4** (unit): Given a customer named "<b>Ana</b> & Co", when the email is built, then the HTML shows this as text and does not make it bold.
- **AC-5** (unit): Given a name or subject with a line break, when the email is built, then the subject is one line.
- **AC-6** (unit): Given incomplete business details, a missing link code, or a site address that does not start with "https://", when the email is built, then it fails and returns no email.
- **AC-7** (unit): Given a text with two paragraphs and "https://example.com/sale", when the email is built, then the HTML has two paragraphs and a link to exactly that address.

## Test plan
Unit tests in `src/modules/sending/`, comparing exact results.

### Notes for the developer
- The code comes after `#`, so that it is not sent to the web server or written to its logs.
- Add the plain-text version and the sender name to `EmailMessage`.
- Use simple HTML with styles on the elements, one column and at most 600 pixels wide, because email programs ignore much of modern CSS.
- The local mode may use an `http://127.0.0.1` address for the preview.

## Edge cases
- Quotes or `javascript:` in a button address are refused.
- An empty heading or button leaves no empty space.
- A very long word does not make the email wider than a phone.

## Out of scope
Pictures (EC-041), attachments, and one-click unsubscribe buttons inside Gmail. Those buttons need a mail header that the documented free mail service cannot set.

## Open questions
None.
