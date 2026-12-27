---
id: H-01
title: Set up git and protect customer data
group: A. Foundation
depends_on: []
---
# H-01: Set up git and protect customer data

## Goal
Start version control so that customer data and secrets cannot be committed.

## Why
`clients.csv` holds real names, emails and phone numbers. Once personal data reaches git history, it is hard to remove.

## Tasks
1. Before the first `git add`, create `.gitignore` covering `clients.csv`, `*.csv`, `data/`, `.env*`, service account keys, `node_modules/`, `dist/`, `coverage/` and test reports.
2. Allow exceptions only for `.env.example` and made-up test data in `tests/fixtures/`.
3. Run `git init` with `main` as the default branch and add `https://github.com/sammogo/email_console.git` as `origin`.
4. Add a pre-commit check, `harness/checks/no-private-data`, that inspects staged content, not just file names. It blocks CSV files outside `tests/fixtures/`, key files and email addresses outside approved test domains such as `example.com`. Needed project addresses go in a reviewed allowlist.
5. Add `.gitattributes` so line endings match on Windows and Linux.

## Acceptance criteria
- [ ] `git check-ignore clients.csv` confirms the file is ignored.
- [ ] A forced attempt (`git add -f clients.csv`, then commit) is blocked.
- [ ] A file containing a fake private key is blocked.
- [ ] Made-up data in `tests/fixtures/` can be committed.
- [ ] The first commit contains no customer data or secrets.

## How to verify
Run the forced attempts in a temporary clone with a fake `clients.csv`. Never use the real file.

## Out of scope
Pushing to GitHub (H-16).

## Decision for the project owner
Moving `clients.csv` outside the project folder is safer, because ignoring a file does not stop scripts from reading it. See H-15.
