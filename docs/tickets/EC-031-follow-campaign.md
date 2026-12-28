---
id: EC-031
title: Follow the progress of a campaign
requirements: [REQ-014, REQ-015, REQ-026]
depends_on: [EC-043]
critical: false
---
# EC-031: Follow the progress of a campaign

## Goal
The owner sees at any time, on any device, how far a campaign is and which emails had problems.

**Shows the owner:** a progress page with clear numbers.

## User story
As the owner, I want to follow my campaign, so that I know whether everything works.

## Acceptance criteria
- **AC-1** (e2e): Given a campaign with 10 recipients of which 4 are sent, 1 failed, 1 uncertain and 1 skipped, when the owner opens it, then she sees these numbers and "3 remaining".
- **AC-2** (e2e): Given an open progress page, when the job sends another email, then the numbers change without a reload.
- **AC-3** (e2e): Given failed, uncertain and skipped recipients, when the owner opens one of these numbers, then she sees the customers and the reason for each.
- **AC-4** (e2e): Given an uncertain email, when she opens it, then the text says that it may have arrived and will not be sent again automatically.
- **AC-5** (unit): Given emails remain and no account is chosen, or the chosen one has not run for 60 minutes, when the page is shown, then it warns that sending has stopped, with the reason and next step from EC-042.
- **AC-6** (unit): Given the daily limit is reached, when the page is shown, then it says that sending continues within 24 hours and shows the new expected finish date.
- **AC-7** (unit): Given a campaign with 1,400 recipients, when its page opens, then at most 5 documents are read, and a list of recipients reads at most 50 at a time.

## Test plan
Unit tests for messages, dates and read counts. Browser tests that change the data in the emulator.

### Notes for the developer
Show the `counts` saved with the campaign. Remaining is the total minus all other numbers. The time of the last run is in `senders` (EC-043). Show the problem that EC-044 saves on a campaign, if there is one.

## Edge cases
- The page is open for hours: it must not keep reading without changes.
- The campaign is finished with 0 sent.
- "Finished" with uncertain emails is not shown as a complete success.

## Out of scope
Opens and clicks, and sending uncertain or failed emails again.

## Open questions
- Assumption: the owner contacts customers with an uncertain email herself if it matters.
