import { isBelugaToolName } from '../shared/beluga-servers.js';
import { OWNER_DECLINED, type PolicyContext, SECRET_DECLINED, declinedReason, decideTool, denyReason } from './policy.js';
import type { RunTools } from './run-tools.js';
import type { AgentRunInput, JudgedCall } from './types.js';

export { OWNER_DECLINED };

type GateInput = Pick<AgentRunInput, 'vetTool' | 'canUseTool' | 'canUseSecret' | 'asksFirst'>;

/**
 * Whether one tool call may run, the way every runtime asks it: the run's vetTool first (a
 * friend's limits), then Beluga's policy, then you (canUseSecret for a .env file, canUseTool for
 * the rest). Undefined: allowed; a string: denied, and why. Claude's canUseTool asks this, and so
 * does the stdio tool server (agent/tool-host.ts), so a call denied one way is denied the other.
 */
export async function gateTool(toolName: string, toolInput: Record<string, unknown>, input: GateInput, policy: PolicyContext): Promise<string | undefined> {
  const veto = input.vetTool?.(toolName, toolInput);
  if (veto) return veto;
  const decision = decideTool(toolName, toolInput, policy);
  if (decision === 'deny') return denyReason(toolName, toolInput, policy);
  if (decision === 'secret') return (await input.canUseSecret?.(toolName, toolInput)) ? undefined : SECRET_DECLINED;
  if ((decision === 'allow' && !input.asksFirst?.(toolName)) || (await input.canUseTool(toolName, toolInput))) return undefined;
  return declinedReason(toolName, toolInput, policy);
}

/**
 * The same for a call that may come through the search (agent/capability-tools.ts): the real tool is
 * judged, never the one that carries it, with what the owner's own settings say of it. `allowed`:
 * whether a yes in those settings means no question, as it does in the agent that would have read it.
 */
export async function gateCall(tools: Pick<RunTools, 'judge'>, toolName: string, toolInput: Record<string, unknown>, input: GateInput, policy: PolicyContext, opts: { readonly allowed?: boolean } = {}): Promise<string | undefined> {
  const call = tools.judge(toolName, toolInput);
  if ('refused' in call) return call.refused;
  return gateTool(call.name, call.input, underRule(call.rule, input, opts), policy);
}

/** A tool of the owner's own servers, which their agent would reach without Beluga. Beluga's own tools, and reading a skill, are judged by Beluga alone. */
export function isServerTool(call: JudgedCall): call is Extract<JudgedCall, { readonly name: string }> {
  return !('refused' in call) && (call.server === true || (call.name.startsWith('mcp__') && !isBelugaToolName(call.name)));
}

/**
 * While Codex makes a plan, it asks nothing and runs only the server tools that need no question. A call
 * through the search is no way around that: why it's refused, or undefined when it may go on.
 */
export function notInPlan(tools: Pick<RunTools, 'judge'>, toolName: string, toolInput: Record<string, unknown>): string | undefined {
  const call = tools.judge(toolName, toolInput);
  return isServerTool(call) && call.rule !== 'allow' ? `Planning only looks: ${call.name} may change something, so it waits until the plan is approved. Say in the plan what it will do.` : undefined;
}

/** What a run asks with the owner's rule on this call: a question they want is asked, one they answered is not. */
export function underRule(rule: 'ask' | 'allow' | undefined, input: GateInput, opts: { readonly allowed?: boolean } = {}): GateInput {
  if (rule === 'ask') return { ...input, asksFirst: () => true };
  return rule === 'allow' && opts.allowed && !input.asksFirst ? { ...input, canUseTool: async () => true } : input;
}
