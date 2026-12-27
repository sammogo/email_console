---
name: discover
description: Interviews the project owner in plain language and records the answers as requirements. Use for new ideas, unclear requirements or open questions, before any tickets are written.
---
# Discover

Turn an idea into confirmed requirements. **Write no code and no tickets.**

Topic from the project owner: $ARGUMENTS

1. **Read** `docs/product/requirements.md`, `docs/product/open-questions.md` and `docs/decisions/`. Never ask something that is already answered there.
2. **Find what is missing:** who uses it, what they see, what happens when something goes wrong, limits, privacy, cost, and how to tell that it works.
3. **Ask** with the AskUserQuestion tool, at most three questions at a time.
   - Use plain language without technical terms.
   - Put your recommended answer first and say why.
   - Ask only what changes the product. Decide technical details yourself and record them.
4. **Save after every round**, so that nothing is lost if the session stops:
   - Requirements go in `requirements.md` as `### REQ-000 (must): Title` or `(later)`, with the next free number and a testable description.
   - Answers go under "Answered" in `open-questions.md` with the date.
   - Things only the business owner knows stay open, with the requirements they affect.
   - Assumptions are labelled as assumptions, never as facts.
5. **Repeat** until the remaining unknowns do not block the work. An unanswered question must not stop unrelated topics.
6. **Finish** with a short summary of what was added, what is still open and what it blocks. Ask the project owner to confirm the requirements, then suggest `/plan`.
