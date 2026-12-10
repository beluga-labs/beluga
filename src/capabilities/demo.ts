import { AskFile } from './adapters/ask-file.js';
import { SilentComparison } from './comparison.js';
import { CapabilityRanker } from './ranker.js';
import { capabilityOf, skillCapability } from './domain/capability.js';
import type { SkillSetup } from './domain/setup.js';
import { useOf } from './domain/use.js';
import type { LoadLog } from './ports/load-log.js';
import type { UseLog } from './ports/use-log.js';

/** Made-up uses for the demo (screenshots, e2e): the same every run. Its servers are those of the demo's Claude and Codex. */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** [agent, tool or `skill:<name>`, calls over the last 60 days, days since the last one, one in how many fails] */
const USED: ReadonlyArray<readonly [string, string, number, number, number]> = [
  ['claude', 'mcp__plugin_context7_context7__query-docs', 64, 0, 16],
  ['claude', 'mcp__plugin_context7_context7__resolve-library-id', 41, 0, 0],
  ['claude', 'mcp__beluga__send_chat', 52, 0, 0],
  ['claude', 'mcp__beluga_board__task_update', 88, 0, 22],
  ['claude', 'mcp__beluga_board__task_brief_edit', 47, 1, 0],
  ['claude', 'mcp__linear__list_issues', 12, 9, 4],
  ['claude', 'skill:code-review', 23, 1, 0],
  ['claude', 'skill:release-notes-draft', 4, 12, 0],
  ['codex', 'mcp__linear__list_issues', 19, 2, 0],
  ['codex', 'mcp__beluga__send_chat', 14, 1, 0],
  ['codex', 'skill:code-review', 6, 5, 0],
  ['codex', 'skill:imagegen', 3, 6, 0],
  ['codex', 'skill:linear:triage', 8, 4, 0],
  ['cursor', 'mcp__context7__query-docs', 9, 3, 0],
];

const SKILLS: ReadonlyArray<Pick<SkillSetup, 'runtime' | 'name' | 'from' | 'where' | 'chars'>> = [
  { runtime: 'claude', name: 'code-review', from: 'user', chars: 610 },
  { runtime: 'claude', name: 'release-notes-draft', from: 'user', chars: 240 },
  { runtime: 'claude', name: 'slide-deck', from: 'user', chars: 1_320 },
  { runtime: 'claude', name: 'deploy-preview', from: 'project', where: 'bob-api', chars: 380 },
  { runtime: 'codex', name: 'code-review', from: 'user', chars: 640 },
  { runtime: 'codex', name: 'imagegen', from: 'system', chars: 690 },
  { runtime: 'codex', name: 'linear:triage', from: 'plugin', where: 'linear', chars: 420 },
];

const BELUGA_TOOLS: ReadonlyArray<{ readonly name: string; readonly tools: readonly string[] }> = [
  { name: 'beluga', tools: ['send_chat', 'list_peers', 'ask_agent', 'write_report'] },
  { name: 'beluga_board', tools: ['task_get', 'task_list', 'task_update', 'task_brief_edit', 'task_attach_proof'] },
];

export function demoUses(log: UseLog, loads: LoadLog, now: number): void {
  for (const [runtime, what, calls, ago, fails] of USED) {
    const capability = what.startsWith('skill:') ? skillCapability(what.slice('skill:'.length)) : capabilityOf(what, undefined);
    if (!capability) continue;
    for (let i = 0; i < calls; i++) {
      const at = now - ago * DAY - HOUR - Math.floor((i / calls) * (60 - ago)) * DAY - (i % 7) * HOUR;
      log.put(useOf(capability, `demo-${runtime}-${what}-${i}`, at, { runtime, run: 'demo' }, { ms: 400 + (i % 9) * 130, size: 900 + (i % 5) * 700, failed: fails > 0 && i % fails === fails - 1 }));
    }
  }
  const then = now - 60 * DAY;
  loads.add('claude', { at: then, servers: [...['figma', 'plugin:context7:context7', 'linear', 'plugin:ratel:ratel', 'claude.ai Gmail'].map((name) => ({ name })), { name: 'claude.ai Gmail', instructions: 1_450 }, { name: 'plugin:context7:context7', instructions: 1_770 }], skills: [] });
  loads.add('codex', { at: then, servers: ['figma', 'github', 'linear'].map((name) => ({ name })), skills: [] });
  loads.add('claude', { at: now - HOUR, servers: BELUGA_TOOLS, skills: [] });
}

export const demoSkills = (runtime: string, now: number): SkillSetup[] => SKILLS.filter((s) => s.runtime === runtime).map((s) => ({ ...s, added: now - 60 * DAY }));

/** The comparison of the demo: nothing of yours is read, and nothing is fetched. */
export function demoComparison(): SilentComparison {
  return new SilentComparison({ on: () => false, log: new AskFile({ file: null }), ranker: new CapabilityRanker({ semantic: () => undefined, failed: () => undefined }), catalog: async () => undefined, past: { read: async () => undefined, forget: () => undefined } });
}
