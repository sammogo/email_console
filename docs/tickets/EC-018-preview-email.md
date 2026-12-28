---
id: EC-018
title: Preview an email as a real customer sees it
requirements: [REQ-009, REQ-026]
depends_on: [EC-007, EC-017, EC-042]
critical: false
---
# EC-018: Preview an email as a real customer sees it

## Goal
The owner sees the finished email for any customer before sending anything.

**Shows the owner:** her template with a real name and the full footer.

## User story
As the owner, I want to see what a customer will get, so that I notice mistakes in time.

## Acceptance criteria
- **AC-1** (e2e): Given a template with `{{firstName}}` and the customer Ana, when the owner opens the preview and chooses Ana, then the subject and text show "Ana".
- **AC-2** (e2e): Given a customer without a name, when she is chosen, then the preview shows the fallback.
- **AC-3** (e2e): Given complete business details and a chosen sending account, when the preview opens, then the sender's name and address, the business address, contact and unsubscribe link are visible.
- **AC-4** (e2e): Given incomplete business details, when the preview opens, then a message lists what is missing and links to Settings.
- **AC-5** (e2e): Given an open preview, when the owner presses the unsubscribe link in it, then nobody is unsubscribed.
- **AC-6** (e2e): Given unsaved changes in the editor, when she opens the preview, then it shows the changed text.
- **AC-7** (e2e): Given the preview, when she switches between "Phone" and "Computer", then the email is shown 375 and 600 pixels wide.

## Test plan
Browser tests with made-up customers.

### Notes for the developer
Use the function from EC-017, not a copy. Show the HTML in a sandboxed frame that cannot run scripts or open links. Choose customers with the search from EC-007.

## Edge cases
- No customers exist yet: use the made-up customer "Ana Example".
- The chosen customer was deleted.
- No sending account is chosen: show "No sending account chosen" as the sender, with a link to Settings.

## Out of scope
Showing how each email program looks, pictures (EC-041), and sending a test (EC-030).

## Open questions
None.
