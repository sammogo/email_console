# Architecture

## How it works

```text
Admin panel (Firebase Hosting) ──→ Firestore ←── Unsubscribe page (Firebase Hosting)
                                      │
                                      ↓ queue
                        Cloud worker (Google Apps Script, on a timer)
                                      │
                                      ↓
                         Chosen Gmail account → customer
```

Everything runs on free plans without a payment card. No product features exist yet, and the cloud path still needs to be proven with real accounts.

Each Gmail account that may send has its own copy of the cloud worker. The admin panel chooses which one sends (REQ-026). Script locks are not shared between copies, so database checks prevent double sending.

## Folders

| Folder | Holds | May import |
|---|---|---|
| `src/app` | Admin screens | `modules`, `adapters`, `shared` |
| `src/unsubscribe` | Public unsubscribe page | `modules`, `adapters`, `shared` |
| `src/worker` | Cloud sending job | `modules`, `adapters`, `shared` |
| `src/adapters` | Firebase and Gmail connections, plus fakes | `modules`, `shared` |
| `src/modules` | Business logic: contacts, groups, templates, campaigns, sending, suppression | other `modules`, `shared` |
| `src/shared` | Small general helpers | nothing else in `src` |

## Rules
1. **Business logic is pure.** `src/modules` never uses React, Firebase, Gmail, `fetch` or browser storage directly. It defines an interface, and an adapter implements it.
2. **Only adapters contact outside services.** Every adapter has a fake for tests.
3. **The three programs are separate.** The admin panel, unsubscribe page and worker share code only through `modules`, `adapters` and `shared`.
4. **The worker is one plain JavaScript file.** Apps Script has no npm, `fetch` or browser features, and it stops a run after 6 minutes.
5. **Time is passed in.** Logic that depends on dates receives a clock, so tests can skip days.

`npm run check:architecture` and `npm run check:lint` enforce rules 1 to 3.

## Decisions
See [docs/decisions](docs/decisions/).
