---
id: H-03
title: Write the agent instructions and architecture guide
group: A. Foundation
depends_on: [H-02]
---
# H-03: Write the agent instructions and architecture guide

## Goal
Give every agent a short, accurate map of the project.

## Why
Long instruction files are followed less reliably. Claude Code's guidance is to stay under 200 lines.

## Tasks
1. Write `AGENTS.md` (about 100 lines): purpose, commands, folder map, main rules and links to details.
2. Write `CLAUDE.md` that imports `@AGENTS.md` and adds only Claude-specific notes.
3. Write `ARCHITECTURE.md` covering:
   - the flow: admin panel → Firestore queue → Apps Script → Gmail;
   - allowed dependencies: `app` and `worker` → `modules` → `shared`;
   - business logic in `modules` never imports Firebase, Gmail, React or Apps Script directly;
   - only `adapters` connects to outside services, and each adapter has a fake.
4. Record these decisions in `docs/decisions/`: Firebase Spark, Gmail, Apps Script and this harness design. Include the reason and rejected options.
5. Mark unproven assumptions clearly, especially Gmail API sending above 100 emails a day.

## Acceptance criteria
- [ ] `AGENTS.md` and `CLAUDE.md` are each under 200 lines.
- [ ] Every listed command exists and works.
- [ ] All links between documents work.
- [ ] A fresh Claude session can correctly state how to verify work, where business logic goes and what is forbidden.

## How to verify
Run each command, check the links, and ask a fresh session the three questions above.

## Out of scope
Enforcing the rules (H-10, H-12 and H-15).
