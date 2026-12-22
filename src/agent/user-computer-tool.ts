import { z } from 'zod';
import { type ComputerWant, MAX_ASK_COMMAND, MAX_ASK_SECONDS } from '../shared/computer-ask.js';
import { tool } from './tool-kit.js';

/**
 * user_computer (BLG-1701): an agent on a factory looks at the computer of the member it works for.
 * One tool, and few words: a local model reads every one of them on each message (lean-run.ts). It
 * is there only in a run that member's own message started. Their computer decides each request
 * (machines/factory-asks.ts).
 */
export type AskUserComputer = (want: ComputerWant) => Promise<string>;

export function userComputerToolDef(ask: AskUserComputer) {
  return tool(
    'user_computer',
    'You run on a factory; this reaches the user’s own computer. Use it when they mean something that is there and not here. No arguments: their projects and git status. path: read a file or list a folder. command: run it in a project’s folder (they are asked first). If it is refused or offline, go on without it.',
    {
      project: z.string().max(200).optional().describe('Its name there'),
      path: z.string().max(1000).optional().describe('In the project, or a full path'),
      command: z.string().max(MAX_ASK_COMMAND).optional(),
      timeout_sec: z.number().int().min(1).max(MAX_ASK_SECONDS).optional(),
    },
    async (a) => {
      try {
        if (a.path && a.command) throw new Error('Give path or command, not both.');
        const at = a.project ? { project: a.project } : {};
        const want: ComputerWant = a.command ? { kind: 'run', command: a.command, ...at, ...(a.timeout_sec ? { timeoutSec: a.timeout_sec } : {}) } : a.path || a.project ? { kind: 'read', path: a.path || '.', ...at } : { kind: 'projects' };
        return { content: [{ type: 'text' as const, text: await ask(want) }] };
      } catch (err) {
        return { content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }], isError: true };
      }
    },
  );
}
