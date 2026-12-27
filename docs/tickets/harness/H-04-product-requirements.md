---
id: H-04
title: Write the product requirements
group: B. Requirements and tickets
depends_on: [H-02]
---
# H-04: Write the product requirements

## Goal
Combine the agreed ideas into one source of truth for the PO agent.

## Tasks
1. Create `docs/product/requirements.md` with numbered requirements (`REQ-001`, and so on) covering:
   - Google sign-in for approved accounts;
   - client import, search, editing and duplicate handling;
   - consent records and unsubscribe;
   - multiple templates with customer names and fallback greetings;
   - customer groups, with clients allowed in more than one;
   - sending to everyone, groups or selected clients, with one email per address;
   - cloud sending with the computer off, daily limits, pause, resume and cancel;
   - progress, send history and backup download.
2. Mark each requirement as must-have or later.
3. Add quality requirements: $0 running cost, no credit card, no duplicate sends, privacy and phone-friendly screens.
4. Create `docs/product/open-questions.md`, with an owner and the affected requirements for each question:
   - How were the emails collected, and is there proof of consent?
   - Where are the business and its clients located?
   - Is it a free Gmail or paid Workspace account, and is it her main inbox?
   - Which mailing address should appear in emails?
   - Is a sending time of up to 15 days acceptable?
5. Describe the client list using totals only. Never copy client details.

## Acceptance criteria
- [ ] Every requirement has an ID, priority and testable statement.
- [ ] Unknowns are listed as questions, not written as facts.
- [ ] The document contains no client's personal data.
- [ ] The project owner has approved it.

## How to verify
Compare it with the three reports, then have the project owner review it.

## Out of scope
Product tickets, which PO writes in H-13.
