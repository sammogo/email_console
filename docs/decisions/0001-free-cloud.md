# 1. Firebase Spark, Google Apps Script and Gmail

**Status:** accepted by the project owner. The cloud path is not proven yet.

## Decision
- **Firebase Spark** hosts the admin panel, sign-in and database.
- **Google Apps Script** sends queued emails on a timer.
- **A Gmail account chosen in the admin panel** is the sender. Each account is connected once by hand, because Apps Script sends as the account that owns the timer.
- **Pictures** are stored in Firestore and sent inside the email.

## Why
The business cannot spend anything, Google services are preferred, and sending must continue with the computer off. None of these need a payment card. If a Spark limit is reached, the service pauses instead of charging.

## Rejected
| Option | Reason |
|---|---|
| Firebase Functions, Cloud Run | Need a payment card, and budget alerts do not cap charges |
| GitHub Actions as the sender | Its terms limit it to building and testing software |
| Sending from the browser | The computer would have to stay on |
| Cloudflare Workers | Workable backup, but adds a company and a stored Gmail key |
| Firebase file storage for pictures | Needs a payment card |
| Paid email service | Not free at this size |

## Consequences
- Sending to everyone takes days: 100 emails a day is documented, and about 400 is unproven.
- There are no delivery reports. Bounces arrive in the owner's inbox.
- Gmail and Firestore stay behind adapters so that they can be replaced.
