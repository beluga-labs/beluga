import { z } from 'zod';
import { CALL_TOOL, FIND_TOOL, READ_SKILL_TOOL, SEARCH_SUITE } from '../shared/capability-calls.js';
import { tool, toolSuite } from './tool-kit.js';
import type { CapabilityDesk } from './types.js';

/** How an agent reaches the owner's MCP servers and skills, and Beluga's other tools, once the owner switched to the search. Your own runs only. */
export function createCapabilityTools(desk: CapabilityDesk) {
  return toolSuite({
    name: SEARCH_SUITE,
    version: '0.1.0',
    // Behind a tool search of the agent's own, each of them would cost one more step.
    alwaysLoad: true,
    tools: [
      tool(
        'find',
        `Find a tool or a skill that is not in your list: the user’s MCP servers and connectors (issues, mail, databases, chat, analytics, browsers…), their skills, and Beluga’s other tools (tasks, sentinels, dashboards, other chats, friends, the phone). Search before you say that you cannot do something. Use a short phrase: an action and the thing it is done to. A result has the tool’s name and input schema for ${CALL_TOOL}, or a skill’s name for ${READ_SKILL_TOOL}. An exact tool name gives that tool.`,
        { query: z.string().min(1).max(500), limit: z.number().int().min(1).max(15).optional().describe('How many results (default 6)') },
        (a) => desk.find(a.query, a.limit),
        { annotations: { readOnlyHint: true } },
      ),
      tool(
        'read_skill',
        'Get the instructions of a skill, then follow them. Read it again when you no longer have its text.',
        { name: z.string().min(1).max(200), arguments: z.string().max(20_000).optional().describe('What the skill is asked to work on') },
        (a) => desk.readSkill(a.name, a.arguments),
        { annotations: { readOnlyHint: true } },
      ),
      tool(
        'call',
        'Call a tool by its full name (mcp__server__tool). You can use a name you know without a search. The tool’s own rules apply: the user may be asked first.',
        { tool: z.string().min(1).max(300), arguments: z.record(z.string(), z.unknown()).optional().describe('The tool’s input, as its schema says') },
        (a, extra) => desk.call(a, extra),
      ),
    ],
  });
}
