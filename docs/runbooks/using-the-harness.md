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
It failed three times. You do not need to do anything: Claude finds the cause, unblocks it with a new approach and continues, at most twice for each ticket. If the ticket text is wrong, the PO agent corrects it to fit the confirmed requirements.

The final report lists every correction, and any ticket that still fails. The reasons are in `harness/tickets.json`. To try such a ticket again, say "unblock EC-001 and continue".

## Changing a quality gate
Edit the setting, run `npm run gates:approve` in your own terminal and commit both files. Without this, `npm run verify` fails.

## Never automatic
Approving new tickets, changing gates, pushing to `main`, deploying and sending real email. Approving and pushing need only your word in the chat. `/build` pushes `integration` and the ticket branches to GitHub, because the full checks run there. The PO, Developer and QA agents can do none of these.
