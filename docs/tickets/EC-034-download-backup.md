---
id: EC-034
title: Download a backup of all data
requirements: [REQ-020, REQ-027, REQ-028]
depends_on: [EC-030, EC-033, EC-044, EC-045]
critical: false
---
# EC-034: Download a backup of all data

## Goal
The owner has her own copy of everything, in one file.

**Shows the owner:** "Download backup" in Settings.

## User story
As the owner, I want a copy of my data, so that I can recover from a mistake.

## Acceptance criteria
- **AC-1** (e2e): Given customers, groups, templates and a finished campaign, when the owner downloads a backup, then one file named with today's date is saved and contains all of them.
- **AC-2** (unit): Given data in every collection that the app uses, when a backup is made, then it includes customers, the do-not-send list, unsubscribe links and requests, erase requests, groups, templates and campaigns with their pictures, recipients, business details and the daily limit.
- **AC-3** (unit): Given a backup, when its content is checked, then the approved accounts, connected sending accounts and chosen sender are not in it, and it holds a format version, the date and the number of records of each kind.
- **AC-4** (unit): Given reading fails halfway, when the backup ends, then no file is offered and a message explains it.
- **AC-5** (unit): Given more than 40,000 records, when a backup is requested, then the recipients of the oldest finished campaigns are left out until it fits, and the screen and the file name those campaigns.
- **AC-6** (e2e): Given the backup button, when the owner looks at it, then a note says that the file contains customer data and must be kept in a safe place.

## Test plan
Unit tests with a fake store. A browser test that reads the downloaded file.

### Notes for the developer
Count the records with count queries first. The 40,000 leaves room below the free 50,000 reads a day. Pictures are stored as text in the file, up to about 0.4 MB for each template or campaign. Test emails are temporary and left out. The file is made in the browser and is not sent anywhere.

## Edge cases
- An empty database gives a valid file.
- Data changes while the backup is made.
- Downloading on a phone.
- Erase requests are still open: the file may contain names that are about to be erased. Say so, and suggest waiting 10 minutes.

## Out of scope
Automatic backups, encryption and restoring (EC-035).

## Open questions
- Assumption: the file is JSON, for restoring and not for reading in a spreadsheet.
