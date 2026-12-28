---
id: EC-015
title: Enter the business details for every email
requirements: [REQ-017]
depends_on: [EC-003]
critical: false
---
# EC-015: Enter the business details for every email

## Goal
The owner enters her business name, mailing address and contact details once, and they appear in every email.

**Shows the owner:** a Settings screen with a preview of the email footer.

## User story
As the owner, I want to enter my shop details once, so that every email shows who it is from.

## Acceptance criteria
- **AC-1** (e2e): Given empty settings, when the owner enters a business name, mailing address and contact email or phone and saves, then they are still there after a reload.
- **AC-2** (unit): Given a missing or blank business name, mailing address or contact, when the details are checked, then they are "incomplete" and every missing part is listed.
- **AC-3** (e2e): Given incomplete details, when the owner opens Settings, then a message says that no email can be sent and lists what is missing.
- **AC-4** (e2e): Given the owner types in the form, when she looks at the footer preview, then it shows the same text with its line breaks.
- **AC-5** (rules): Given a visitor who is signed out or not approved, when they read or write `settings/business`, then access is denied.
- **AC-6** (unit): Given a contact email that is not a valid address, when the owner saves, then it is refused with a plain message.

## Test plan
Unit tests for completeness. Rules tests. Browser tests for the form.

### Notes for the developer
Store in `settings/business`: `name`, `address`, `email`, `phone`. The completeness check goes in `src/modules/campaigns/`, because EC-023, EC-024 and EC-030 use it to block sending.

## Edge cases
- HTML characters in the address are shown as typed.
- Two devices save at the same time: the last one wins.
- Only a phone number, or only an email address, is enough as contact.

## Out of scope
A logo, colors and links to social media.

## Open questions
- Q2 and Q4 (not blocking): the real details are typed into the app by the owner and never stored in the repository. Sending stays blocked until then.
- Assumption: at least one contact, email or phone, is needed.
