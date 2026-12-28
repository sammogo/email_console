---
id: EC-040
title: Add pictures to a template
requirements: [REQ-021, REQ-027]
depends_on: [EC-016]
critical: false
---
# EC-040: Add pictures to a template

## Goal
The owner adds photos to a template. The app makes them small and removes hidden data.

**Shows the owner:** "Add picture" in the template editor.

## User story
As the owner, I want to show my products, so that announcements look attractive.

## Acceptance criteria
- **AC-1** (e2e): Given a template, when the owner adds a photo with a description and saves, then both are still there after a reload.
- **AC-2** (e2e): Given a JPEG photo of 4,000 by 3,000 pixels that contains a location, when it is saved, then the saved picture is a JPEG at most 1,000 pixels wide and 100 KB, and contains no location.
- **AC-3** (unit): Given an SVG, a PDF, an animated picture or a text file renamed to "photo.jpg", when it is added, then it is refused with a plain message that names the allowed kinds.
- **AC-4** (unit): Given a picture without a description, a fourth picture or a file over 15 MB, when the owner adds it, then it is refused and the reason is named.
- **AC-5** (e2e): Given a template with a picture, when she copies it and deletes the original, then the copy still shows the picture.
- **AC-6** (unit): Given a template with pictures, when a picture is removed and saved, or the template is deleted, then the unused pictures are deleted in the same step.
- **AC-7** (rules): Given a template picture that is not marked as JPEG, is over 100 KB or is not number 1 to 3, or a visitor who is signed out, when it is written, then the write is denied.

## Test plan
Unit tests for the checks and for choosing size and quality. Rules tests. Browser tests with small made-up pictures.

### Notes for the developer
- `templates/{id}/pictures/{1..3}`: `data` (bytes), `type: 'image/jpeg'`, `width`, `height`, `alt`, `position` (`above` or `below` the text). A copied template gets its own copies, so nothing needs to be counted or shared.
- Check the first bytes of the file, not only its name. Allowed are JPEG, PNG and WebP. Every picture is drawn again and saved as JPEG on white, which removes hidden data. Lower the quality, then the width, until it fits.
- The browser drawing code is an adapter. The template list must not read pictures.
- Why 100 KB: 3 pictures are about 400 KB per read. If all 144 runs a day read them, that is about 1.7 GiB a month of the free 10 GiB. A campaign to 1,413 customers also puts up to about 0.6 GB in the sender's Gmail.

## Edge cases
- A phone photo in a format that the browser cannot open: say so and suggest JPEG.
- A photo that is stored sideways is shown upright.
- A very small picture is not enlarged.
- Saving fails: neither the text nor the pictures change.

## Out of scope
Cropping, animated pictures, a picture library and pictures from a web address.

## Open questions
- Assumption: up to 3 pictures per template, each with a required description of 1 to 200 characters, placed above or below the text.
