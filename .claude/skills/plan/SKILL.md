---
name: plan
description: Has the PO agent turn confirmed requirements into tickets, then prepares them for the project owner's approval. Use after /discover.
---
# Plan

Scope from the project owner: $ARGUMENTS (if empty, all must-have requirements without a ticket)

1. Run `npm run tickets:coverage` to see which requirements still need tickets. If a requirement in scope is not confirmed, suggest `/discover` first.
2. Run `npm run role -- begin po`.
3. Start the `po` agent with the requirement IDs in scope and all relevant answers. It cannot see this conversation.
4. Run `npm run role -- end po`. If it fails, show the changed files to the project owner and stop.
5. If PO returned questions, ask the project owner with AskUserQuestion, save the answers as in `/discover`, and continue with the same agent. Keep planning the parts that are not affected.
6. Run `npm run tickets:check` yourself. Send problems back to PO.
7. Read the tickets critically. Send back any that are too large, vague or impossible to test.
8. Show the project owner a short table with the order, ticket, what it delivers and its dependencies, plus the main risks and blocked questions.
9. Tell the project owner how to approve. **You cannot approve tickets yourself**:

   ```
   npm run ticket -- approve EC-001 EC-002
   ```

   They run this in their own terminal. After that, `/build` can start.

Write no app code.
