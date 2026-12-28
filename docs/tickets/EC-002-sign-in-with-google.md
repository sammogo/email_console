---
id: EC-002
title: Sign in with Google from an approved list
requirements: [REQ-001, REQ-022]
depends_on: []
critical: false
---
# EC-002: Sign in with Google from an approved list

## Goal
Only approved Google accounts can open the admin panel or reach any data.

**Shows the owner:** a sign-in page, and the panel after signing in with an approved account.

## User story
As the owner, I want only accounts I approved to get in, so that nobody else sees my customers.

## Acceptance criteria
- **AC-1** (rules): Given a visitor who is signed out, signed in with an unlisted address, or signed in with a listed but unverified address, when they read or write `settings/business`, then access is denied.
- **AC-2** (rules): Given a verified account whose lower-case address is a document ID in `allowedUsers`, when it reads and writes `settings/business`, then both work.
- **AC-3** (rules): Given an approved account, when it tries to create, change, delete or list documents in `allowedUsers`, then every attempt is denied, while reading its own entry works.
- **AC-4** (e2e): Given an approved local account, when it signs in, then the panel opens and shows its address and a "Sign out" button that returns to the sign-in page.
- **AC-5** (e2e): Given a local account that is not approved, when it signs in, then it sees "This account does not have access" and a way to use another account, and no panel content.
- **AC-6** (unit): Given the hosted site, when the app starts, then it loads its Firebase settings from `/__/firebase/init.json` and offers only Google sign-in.
- **AC-7** (unit): Given the local development site, when the app starts, then it connects only to the emulators in `firebase.json` and offers a local test sign-in.

## Test plan
Rules tests with the emulator. Unit tests for choosing hosted or local mode. Browser tests with local accounts.

### Notes for the developer
- Reading settings from `/__/firebase/init.json` keeps the Google API key out of the public repository.
- The Google pop-up needs the internet, which tests block. In local mode, show an address field and sign in with a made-up Google credential, which the Auth emulator accepts. Local mode must depend on `import.meta.env.DEV`, so that it is absent from the hosted build.
- In local mode, `owner@example.com` is added to the emulator's `allowedUsers` at sign-in, so that the owner can try the app with `node harness/bin/with-emulators.ts "npm run dev"`. Every other address stays unapproved.
- Put one helper function in `firestore.rules` for "is approved". Later tickets use it.
- Use only queries that need no composite index. The emulator does not report a missing one.

## Edge cases
- The approved entry is removed while the account is signed in: the next request is denied.
- The owner closes the Google window: the sign-in page stays, without an error.
- An address in capital letters.
- No connection while signing in.

## Out of scope
A screen to manage the approved list. The owner adds entries in the Firebase console (EC-038).

## Open questions
- Assumption: every approved account has the same rights.
