import { ownerMcpEntries } from '../../agent/runtime/claude/owner-mcp.js';
import { fromMachine, fromPhone } from '../../core/client-context.js';
import type { ToolOffer, ToolSignIn } from '../../shared/factory-tools.js';
import { type BackDoor, openBackDoor } from './back-door.js';
import { isSignInPage } from './oauth.js';
import { toolOffers } from './offers.js';

/** The member's side of tools on a factory: what this computer has to offer, and the way back of a sign-in page. */

/** This computer's own MCP servers for a factory. Read with no variable but where Claude Code's files are, so none is filled in. */
export function offersHere(folders: readonly string[]): ToolOffer[] {
  const dir = process.env.CLAUDE_CONFIG_DIR;
  return toolOffers(ownerMcpEntries(folders.length ? folders : [process.cwd()], dir ? { CLAUDE_CONFIG_DIR: dir } : {}));
}

/** One sign-in at a time for each tool: a new one ends the one before. */
const open = new Map<string, BackDoor>();

export async function signInFromHere(key: string, call: (method: 'factory.tools.signIn' | 'factory.tools.signedIn', arg: unknown) => Promise<unknown>): Promise<ToolSignIn> {
  if (fromMachine() || fromPhone()) throw new Error('Sign in from the Beluga app on the computer in front of you: the page has to come back to it.');
  open.get(key)?.close();
  const door = await openBackDoor();
  open.set(key, door);
  try {
    const started = (await call('factory.tools.signIn', door.redirect)) as ToolSignIn;
    if (!('url' in started)) {
      door.close();
      return started;
    }
    // The factory is another computer: only a web page is opened here, and only its own answer is taken.
    const url = new URL(started.url);
    const state = url.searchParams.get('state');
    if (!isSignInPage(url) || !state) throw new Error('The factory gave no page to sign in on.');
    door.expect(state, ({ iss, ...back }) => call('factory.tools.signedIn', started.iss ? { ...back, iss } : back));
    return { url: url.href };
  } catch (err) {
    door.close();
    throw err;
  }
}
