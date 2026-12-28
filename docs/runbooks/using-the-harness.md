# Using the harness

## First time on a computer
```
npm ci
npx playwright install chromium
npm run setup:java
npm run verify:full
```

## Everyday work

| Step | Where | What to do |
|---|---|---|
| 1. Describe | Claude Code | `/discover customer groups` and answer the questions |
| 2. Plan | Claude Code | `/plan`, then read the tickets in `docs/tickets/` |
| 3. Approve | Claude Code | Say "approve all tickets", or "approve EC-002 and EC-003" |
| 4. Build | Claude Code or your terminal | `/build`, or `npm run build:unattended -- 20` |
| 5. Review | Your terminal | `npm run ticket -- list`, `npm run dev`, then merge `integration` into `main` |

`build:unattended` runs without questions. The number is the most it may spend, in dollars of Claude usage. It stops there, and starting it again continues where it left off.

## When a ticket is blocked
It failed three times. Read the reasons in `harness/tickets.json`.
- **The ticket is wrong:** edit it on `integration`, commit, and say "approve EC-001".
- **The ticket is right:** say "unblock EC-001 and continue".

## Changing a quality gate
Edit the setting, run `npm run gates:approve` in your own terminal and commit both files. Without this, `npm run verify` fails.

## Never automatic
Approving tickets, changing gates, pushing, deploying and sending real email. Approving, unblocking and pushing need only your word in the chat. The PO, Developer and QA agents can do none of these.
