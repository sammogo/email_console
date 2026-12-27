@AGENTS.md

## Claude Code
- `/discover` interviews the project owner, `/plan` writes tickets and `/build` works through approved tickets.
- The roles are in `.claude/agents/`: `po`, `developer` and `qa`.
- `harness/bin/guard.ts` runs before every tool call. If it blocks an action, read the reason and choose another way. Do not work around it.
