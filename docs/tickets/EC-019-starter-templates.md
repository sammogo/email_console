---
id: EC-019
title: Add four starter templates
requirements: [REQ-010]
depends_on: [EC-016]
critical: false
---
# EC-019: Add four starter templates

## Goal
The owner starts from a good example instead of an empty page.

**Shows the owner:** four ready examples: announcement, promotion, new product and loyalty thank-you.

## User story
As the owner, I want ready examples, so that I can write my first email in minutes.

## Acceptance criteria
- **AC-1** (e2e): Given the Templates screen, when the owner opens "Start from an example", then she can choose Announcement, Promotion, New product and Loyalty thank-you.
- **AC-2** (e2e): Given she chooses "Promotion", when the editor opens, then it holds that example and saving it creates her own template.
- **AC-3** (e2e): Given she changed and saved a template made from "Promotion", when she opens the examples again, then "Promotion" has its original text.
- **AC-4** (unit): Given each of the four examples, when it is checked with the rules from EC-016, then there are no problems and it uses `{{firstName}}`.
- **AC-5** (unit): Given a customer without a name, when each example is filled in, then no `{{` remains and the greeting is "Hi there".
- **AC-6** (unit): Given each example, when its text is read, then every part that she must replace is in square brackets, such as "[product name]".
- **AC-7** (unit): Given a template that still has a part such as "[product name]", when it is checked before sending, then a warning names that part.

## Test plan
Unit tests over all four examples. Browser tests for choosing one.

### Notes for the developer
The examples are part of the app, not stored in the database. EC-023 shows the warning from AC-7.

## Edge cases
- Choosing the same example twice creates two separate templates.
- Square brackets that the owner typed herself only cause a warning and never block sending.

## Out of scope
Examples for holidays, and medical or skin-health claims in the texts.

## Open questions
- Assumption: the texts are friendly, short and in English, and the owner edits them.
