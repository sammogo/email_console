# Email Console

A free tool that lets a small business owner send personalized announcements to customers through her own Gmail. TypeScript, React, Firebase (free Spark plan) and Google Apps Script.

## Commands

| Command | Purpose |
|---|---|
| `npm run verify` | **Proves a change works.** All quick gates, including 100% unit coverage |
| `npm run verify:full -- EC-011` | The same, plus security rules, the E2E tests of that ticket and mutation tests that reuse the results of unchanged code |
| `npm run verify:full` | The same with all E2E tests and complete mutation tests. Only at the end of a build and on GitHub |
| `npm test` | Unit tests only |
| `npm run format` | Fix formatting |
| `npm run dev` | Start the admin panel locally |
| `npm run ticket -- list` | Show ticket progress |
| `npm run tickets:check` | Check the ticket files |

On a new computer, run `npm ci`, `npx playwright install chromium` and `npm run setup:java` first.

## Where things are

| Path | Holds |
|---|---|
| `src/modules/` | Business logic. **New logic goes here** |
| `src/adapters/` | Firebase and Gmail connections, plus fakes |
| `src/app/`, `src/unsubscribe/`, `src/worker/` | Admin panel, public page and cloud job |
| `tests/e2e/`, `tests/rules/` | Browser and database security tests |
| `docs/product/` | Requirements and open questions |
| `docs/tickets/` | Work to do. `_template.md` shows the format |
| `docs/decisions/` | Why things are the way they are |
| `harness/` | Quality gates and ticket tracker |

Read [ARCHITECTURE.md](ARCHITECTURE.md) before changing code in `src/`.

## Rules
1. **Work from an approved ticket.** Build what it says and nothing more. If it is unclear, stop and say so.
2. **Unit tests sit next to the code** as `name.test.ts`. Every file needs 100% coverage, and every test needs a real `expect`.
3. **Never weaken a gate.** No coverage-ignore comments, skipped tests, hidden type errors or changed limits.
4. **Never copy real customer data into the project.** You may read `../Darina-private/clients.csv` to understand the requirements. Its names, emails and phone numbers must never appear in code, tests, tickets, docs or commits, because this repository is public. Use made-up names and `example.com` addresses, and describe the list with totals only.
5. **Never contact real services.** Use the fakes and the local emulators. Do not deploy or send email. Push only when the project owner asks; `/build` may push `integration` and `ticket/` branches. Ticket agents never push.
6. **Stay free.** Do not add anything that needs a payment card, such as Firebase Functions.
7. **Report honestly.** Give the command you ran and its real result, including failures.

## Conventions
- Local imports include the file extension: `import { x } from './x.ts'`.
- No enums, namespaces or constructor parameter properties, because Node runs the TypeScript files directly.
- Pass in the current time and outside services instead of using them directly in logic.
- Explain every new package in your report. Prefer not to add one.
