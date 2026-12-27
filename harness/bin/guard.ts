// Claude Code runs this before every tool call (see .claude/settings.json).
import { text } from 'node:stream/consumers';
import { guard } from '../lib/guard.ts';
import { isRole } from '../lib/roles.ts';

interface HookInput {
  tool_name: string;
  tool_input: Record<string, unknown>;
  agent_type?: string;
}

try {
  const call = JSON.parse(await text(process.stdin)) as HookInput;
  const unattended = process.env.HARNESS_ROLE;
  // Inside an agent, its own name counts. Otherwise the role of an unattended run does.
  const role = [call.agent_type, unattended].find(isRole);
  const result = guard({
    tool: call.tool_name,
    input: call.tool_input,
    role,
    root: process.env.CLAUDE_PROJECT_DIR ?? process.cwd(),
  });
  if (result) {
    const hookSpecificOutput = {
      hookEventName: 'PreToolUse',
      permissionDecision: result.decision,
      permissionDecisionReason: result.reason,
    };
    console.log(JSON.stringify({ hookSpecificOutput }));
  }
} catch (error) {
  // Exit code 2 blocks the action, so a broken guard never lets anything through.
  console.error(`The safety check failed: ${String(error)}`);
  process.exit(2);
}
