import { z } from 'zod';
import { tool } from './tool-kit.js';

/**
 * continue_on (BLG-1536): the chat's agent moves its worktree to another computer of your user's, or
 * a factory, when asked ("move this to build-box and keep working there"), as the Continue On chip
 * does. It moves once this turn ends.
 */

export interface PlacesBridge {
  /** Start the move (it waits for this turn to end) → what the agent tells the user. */
  continueOn(computer: string, opts: { readonly private?: boolean }): string;
}

export const CONTINUE_ON_TOOL = 'mcp__beluga__continue_on';

export function continueOnToolDef(places: PlacesBridge) {
  return tool(
    'continue_on',
    "Move this worktree's chat to another computer of your user's, or a factory (who_can lists them), when your user asks you to (\"move this to build-box and keep working there\"). Its branch, changes not committed, scratch folder and this conversation go along; it moves once this turn ends and the conversation goes on there. On a factory it is your user's and Open to the team, unless private: true.",
    {
      computer: z.string().min(1).max(80).describe('The computer’s name, as who_can or the app shows it'),
      private: z.boolean().optional().describe('On a factory: only your user, and whom they let in, see it'),
    },
    async (a) => {
      try {
        return { content: [{ type: 'text' as const, text: places.continueOn(a.computer, a.private ? { private: true } : {}) }] };
      } catch (err) {
        return { content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }], isError: true };
      }
    },
  );
}
