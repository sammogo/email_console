---
id: EC-047
title: Create a new template while making a campaign
requirements: [REQ-007, REQ-011]
depends_on: [EC-019, EC-021, EC-040]
critical: false
---
# EC-047: Create a new template while making a campaign

## Goal
The owner can write a new template in the middle of making a campaign, without losing anything she already chose.

**Shows the owner:** a "New template" button next to the template choice in a campaign.

## User story
As the owner, I want to create a template from my campaign, so that I do not have to leave and start again.

## Acceptance criteria
- **AC-1** (e2e): Given a campaign draft with a name and 2 selected customers, when the owner presses "New template", writes and saves it, then she is back in that draft with the new template chosen and the same name and customers.
- **AC-2** (e2e): Given she pressed "New template", when she chooses "Empty" or the example "Promotion", then the full editor opens with nothing or with that example.
- **AC-3** (e2e): Given a template with a picture that was made from a campaign, when she opens Templates, then it is listed there with its picture like any other template.
- **AC-4** (e2e): Given a draft with a chosen template, when she presses "New template" and then "Cancel" or Back, then the draft is unchanged and no template was added.
- **AC-5** (e2e): Given campaign details that were not saved yet, when she presses "New template" and reloads the page in the editor, then she can still return to the draft and all those details are there.
- **AC-6** (unit): Given the draft was deleted or confirmed on another device meanwhile, when she saves the template, then the template is kept, the campaign is not created again or changed, and a message explains it.
- **AC-7** (e2e): Given no templates exist, when she makes a campaign, then "New template" is offered in place of the empty list.

## Test plan
Unit tests with a fake store for saving. Browser tests on desktop and phone.

### Notes for the developer
- Save the campaign draft before the editor opens (EC-021 allows incomplete drafts). If that fails, stay on the campaign and show the message.
- Keep the campaign's ID in the page address, such as `/campaigns/{id}/new-template`, so that reload and Back work.
- Reuse the editor with its checks, pictures and question about unsaved changes (EC-016, EC-040). Do not build a second one.
- Save the template, its pictures and the draft's `templateId` in one step. If the draft is no longer there or no longer a draft, save only the template.

## Edge cases
- "Save" is pressed twice: only one template is created.
- The template has a problem, such as an unknown field: she stays in the editor and the draft is unchanged.
- She cancels in a campaign that she had just started: it stays in the list as a draft.
- Another device changed the draft's recipients meanwhile: only the template choice is changed.

## Out of scope
Editing an existing template from a campaign, and templates that belong to only one campaign.

## Open questions
None.
