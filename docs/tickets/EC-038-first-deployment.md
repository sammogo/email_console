---
id: EC-038
title: Put the app online for the first time (owner, by hand)
requirements: [REQ-001, REQ-013, REQ-021, REQ-022, REQ-026, REQ-027, REQ-028]
depends_on: [EC-001, EC-036, EC-037, EC-046, EC-047]
critical: true
---
# EC-038: Put the app online for the first time (owner, by hand)

> **`/build` cannot complete this ticket.** It needs real accounts and a deployment, which agents may not do. The project owner follows the steps below. Leave it as a draft in the tracker.

## Goal
The panel, unsubscribe page and cloud job run on the real free accounts, with only made-up customers.

**Shows the owner:** the app opens on her phone, and a test email reaches her inbox.

## User story
As the project owner, I want to put the app online step by step, so that problems appear before a real customer is involved.

## Acceptance criteria
The person doing the steps checks these by hand. They are marked `e2e` because they cover the whole real path.

- **AC-1** (e2e): Given the online panel, when an approved account and another Google account sign in on a phone, then the first gets in and the second sees "This account does not have access".
- **AC-2** (e2e): Given the panel is online, when every menu item is opened once and each search, group and history list is used, then no error appears, which also shows that no database index is missing.
- **AC-3** (e2e): Given a connected and chosen sending account, when the owner requests a test of a template with a picture, then it reaches her inbox from that account within 20 minutes, shows the picture, and her computer was off.
- **AC-4** (e2e): Given two made-up customers with addresses that the owner controls, when she sends them a campaign, then each gets one email and the panel shows "2 sent".
- **AC-5** (e2e): Given one of these emails, when its unsubscribe link is confirmed, then the next campaign skips that customer.
- **AC-6** (e2e): Given the first day online, when the owner opens the usage pages, then the project is still on Spark, no payment card was added and usage is below the free limits.
- **AC-7** (e2e): Given a made-up customer from the first campaign, when the owner deletes her, then the campaign shows "Deleted customer" within 20 minutes and the same totals.

## Test plan
By hand, only with addresses that the owner controls. `npm run verify:full` must pass first.

### Steps for the owner
Use your own terminal in the project folder. Replace `PROJECT_ID` with the ID from EC-001.

1. Run `npm run verify:full` and `npm run build`.
2. In the Firebase console, turn on **Authentication → Google** and register a **web app** with Hosting.
3. In Firestore, create the collection `allowedUsers`. Add one document for each approved account. The **document ID** is the address in lower-case letters.
4. Run `npx firebase login`, then `npx firebase deploy --only firestore:rules,hosting --project PROJECT_ID`.
5. Open the web address that is shown, and sign in.
6. **Connect a sending account.** Repeat steps 6 to 9 for every Gmail account that may send:
   sign in as that account at `script.google.com` and create a project, or use the one from EC-001. If the account does not own the Firebase project, first give it access as in EC-001, step 11. It can then read all customer data, so only add accounts that the owner controls.
7. Replace the code with `dist/worker/Code.js` and `appsscript.json` with `src/worker/appsscript.json`. Set the Google Cloud project number as in EC-001.
8. Set the script properties `PROJECT_ID` and `SITE_URL` (the web address, without a slash at the end).
9. Run `runQueue` once and allow access. Then add a trigger for `runQueue`: time-driven, every 10 minutes.
10. In the panel, open **Settings**. The account is now listed. Choose it as the sending account.
11. Check AC-1 to AC-7, and delete the made-up customers.

## Edge cases
- The deployment asks for a payment card: stop.
- The panel says that access is missing: check the document ID in `allowedUsers`.
- Remove older triggers and copies, so that each account has exactly one. Extra ones waste the free limits.
- To disconnect an account, delete its trigger and remove its access to the Firebase project.
- After every new version, replace the code in each connected account.

## Out of scope
Real customers (EC-039), an own web domain and automatic deployment.

## Open questions
- [ ] BLOCKING: has EC-001 worked, and has the owner agreed to put the app online? Recommendation: wait for all checks in EC-001, including the 9 days and the second account.
