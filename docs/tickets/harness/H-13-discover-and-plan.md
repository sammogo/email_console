---
id: H-13
title: Create the discover and plan workflows
group: E. Orchestration
depends_on: [H-04, H-05, H-06, H-07]
---
# H-13: Create the discover and plan workflows

## Goal
Turn the project owner's ideas into approved tickets through a guided interview.

## Workflow

```text
/discover → questions → updated requirements → owner confirms
/plan → PO writes tickets → automatic check → owner approves
```

## Tasks
1. Create `.claude/skills/discover/SKILL.md`. It should:
   - read the current requirements and open questions first;
   - ask a few plain-language questions at a time, with a recommended answer;
   - never repeat an answered question;
   - save answers and decisions in `docs/product/`;
   - separate confirmed facts from assumptions.
2. Create `.claude/skills/plan/SKILL.md`. It should:
   - give the confirmed requirements to the PO agent;
   - pass PO's questions to the project owner;
   - run `npm run tickets:check`;
   - show a short summary with order, dependencies and risks.
3. Have the project owner approve tickets by running `npm run ticket -- approve <ID>` in their own terminal.
4. Allow planning to continue on unrelated work when one question is unanswered.

## Acceptance criteria
- [ ] A vague sample request leads to useful questions before any tickets.
- [ ] Answers are saved and not asked again in a new session.
- [ ] Every ticket links to a requirement.
- [ ] A ticket with an unanswered blocking question cannot be approved.
- [ ] No app code is written during either workflow.

## How to verify
Run both workflows with a sample feature, close the session halfway, then resume.

## Out of scope
Building tickets (H-14).
