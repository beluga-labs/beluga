import { createBoardTools } from './board-tools.js';
import { createCapabilityTools } from './capability-tools.js';
import { createCallNotesTools } from './call-notes-tools.js';
import { createChatTools } from './chat-tools.js';
import { createDashboardTools } from './dashboard-tools.js';
import { createMacTools } from './mac-tools.js';
import { createMcpTools } from './mcp-tools.js';
import { createPhoneTools } from './phone-tools.js';
import { createPlanTools } from './plan-tools.js';
import { createSentinelTools } from './sentinel-tools.js';
import { createTaskTools } from './task-tools.js';
import { createThreadTools } from './thread-tools.js';
import type { ToolSuite } from './tool-kit.js';
import { toolCapability } from '../capabilities/domain/capability.js';
import { alwaysVisible } from '../capabilities/domain/visible.js';
import { type ToolCall, realCall } from '../shared/capability-calls.js';
import { createRoomTools } from './tools.js';
import type { AgentLimits, AgentRunInput, CapabilityDesk, JudgedCall, RoomBridge } from './types.js';
import { type ViewShelf, createViewTools } from './view-tools.js';

/**
 * Beluga's tools for one run, by server name: the one registry both mounts serve (Claude's
 * in-process servers, the stdio server for any other runtime). Which suites a run gets is decided
 * here alone, from its input.
 */
export function runToolSuites(input: AgentRunInput, bridge: RoomBridge, shelf: ViewShelf, cwd: string): Record<string, ToolSuite> {
  const askOnly = input.place?.askOnly;
  // A friend's task brings the tools its owner allowed (the screen, device info) as a server of their own.
  const task = input.taskTools ? createTaskTools(input.taskTools) : undefined;
  return {
    beluga: createRoomTools(bridge, askOnly ? input.continueInWorktree : undefined, askOnly ? undefined : input.setup, input.dialogue),
    ...(task ? { beluga_task: task } : {}),
    // Your own runs get the task board (core/board): the task they're doing, and tools to keep it true.
    ...(input.board ? { beluga_board: createBoardTools(input.board, { checkOnly: Boolean(input.boardCheckOnly) }) } : {}),
    // Your own runs get sentinels (core/sentinel): list, set up, run, pause; inside a run, stop it.
    ...(input.sentinelTools ? { beluga_sentinel: createSentinelTools(input.sentinelTools) } : {}),
    ...(input.dashboardTools ? { beluga_dashboard: createDashboardTools(input.dashboardTools) } : {}),
    // A plan's home conversation gets the plan's tools (core/plans).
    ...(input.planTools ? { beluga_plan: createPlanTools(input.planTools) } : {}),
    // "Your Mac" gets its own tools (core/assistant).
    ...(input.macTools ? { beluga_mac: createMacTools(input.macTools) } : {}),
    // Your own runs can drive your phone (core/phone, BLG-150).
    ...(input.phoneTools ? { beluga_phone: createPhoneTools(input.phoneTools) } : {}),
    // Your own runs can look up what was said in calls you were in (core/calls, BLG-715).
    ...(input.callNotesTools ? { beluga_calls: createCallNotesTools(input.callNotesTools) } : {}),
    // Your own runs sign in to your MCP servers from the chat, never /mcp in a terminal (core/mcp-sign-in.ts).
    ...(input.mcpTools ? { beluga_mcp: createMcpTools(input.mcpTools) } : {}),
    // Your own runs can find and read other chats (core/chat-links).
    ...(input.chatTools ? { beluga_chats: createChatTools(input.chatTools) } : {}),
    // Your own runs, when you turned agent threads on (core/threads).
    ...(input.threadTools ? { beluga_threads: createThreadTools(input.threadTools) } : {}),
    beluga_view: createViewTools(shelf, cwd),
  };
}

/** A run's tools as its runtime serves them, and the real tool behind each call it sees. */
export interface RunTools {
  readonly suites: Readonly<Record<string, ToolSuite>>;
  /** What the gate judges (agent/tool-gate.ts): every runtime asks this before any check of its own. */
  readonly judge: (name: string, input: Record<string, unknown>, limits?: AgentLimits) => JudgedCall;
  /** What a step, a title and a trace show. */
  readonly shown: (name: string, input: Record<string, unknown>) => ToolCall;
  readonly desk?: CapabilityDesk;
}

export async function openRunTools(input: AgentRunInput, bridge: RoomBridge, shelf: ViewShelf, cwd: string): Promise<RunTools> {
  const all = runToolSuites(input, bridge, shelf, cwd);
  const desk = await input.capabilities?.(all).catch(() => undefined);
  if (!desk) return { suites: all, judge: (name, args) => ({ name, input: args }), shown: realCall };
  const search = createCapabilityTools(desk);
  return {
    suites: { ...visibleOf(all), [search.name]: search },
    judge: (name, args, limits) => desk.judge(name, args, limits) ?? { name, input: args },
    shown: (name, args) => desk.shown(name, args),
    desk,
  };
}

/** Beluga's tools that stay in the run's own list: the rest are behind the search. */
function visibleOf(all: Readonly<Record<string, ToolSuite>>): Record<string, ToolSuite> {
  return Object.fromEntries(
    Object.entries(all).flatMap(([name, suite]) => {
      const tools = suite.tools.filter((t) => alwaysVisible(toolCapability(name, t.name)?.id ?? ''));
      return tools.length ? [[name, { ...suite, tools }]] : [];
    }),
  );
}
