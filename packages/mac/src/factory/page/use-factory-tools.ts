import { useCallback, useEffect, useSyncExternalStore } from 'react';
import type { FactoryView, SignInTarget } from '@beluga/shared/factory.js';
import { FactoryTools, type ToolRow, type ToolSignIn } from '@beluga/shared/factory-tools.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { toast, useBeluga } from '../../lib/beluga.js';
import { webServed } from '../../lib/boot.js';
import { openExternal } from '../../lib/system.js';

/**
 * The tools on a factory, yours and its own, as every screen shows them: asked when one first does,
 * again after each change, and every few seconds while a sign-in waits for you in the browser.
 */

export interface ToolsState {
  /** Undefined: not heard yet. */
  readonly tools?: FactoryTools;
  /** Why they can't be shown, in words. */
  readonly why?: string;
  /** The tools whose sign-in page is open. */
  readonly waiting: ReadonlySet<string>;
}

const NONE: ToolsState = { waiting: new Set() };
const FRESH_MS = 30_000;
const LOOK_MS = 2_000;
const WAIT_MS = 5 * 60_000;

const states = new Map<string, ToolsState>();
const askedAt = new Map<string, number>();
const listeners = new Set<() => void>();
const set = (factory: string, patch: Partial<ToolsState>): void => {
  states.set(factory, { ...(states.get(factory) ?? NONE), ...patch });
  for (const l of [...listeners]) l();
};

const words = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/^Error:\s*/, '');

async function ask(client: SocketClient, factory: string): Promise<FactoryTools | undefined> {
  askedAt.set(factory, Date.now());
  try {
    const tools = FactoryTools.parse(await client.call('factory.tools.list', factory));
    const { why: _why, ...rest } = states.get(factory) ?? NONE;
    states.set(factory, rest);
    set(factory, { tools });
    return tools;
  } catch (err) {
    const text = words(err);
    set(factory, { why: /^Unknown method|aren’t ready/.test(text) ? 'Its Beluga is older than this. An admin updates it first.' : text });
    return undefined;
  }
}

const rowIn = (tools: FactoryTools | undefined, target: SignInTarget, id: string): ToolRow | undefined => tools?.[target].find((t) => t.id === id);
const wait = (factory: string, id: string, on: boolean): void => {
  const next = new Set(states.get(factory)?.waiting);
  if (on) next.add(id);
  else next.delete(id);
  set(factory, { waiting: next });
};

type ToolMethod = 'factory.tools.add' | 'factory.tools.remove' | 'factory.tools.setOn' | 'factory.tools.setForAll' | 'factory.tools.setValue' | 'factory.tools.signOut';

/** The browser version on another computer: a sign-in page comes back to the computer Beluga runs on, not to this one. */
const cantComeBack = (): boolean => webServed() && !/^(127\.0\.0\.1|localhost|\[::1\])$/.test(location.hostname);

export function useFactoryTools(factory: Pick<FactoryView, 'id' | 'online'>): ToolsState & {
  /** One change there; → whether it was made (why not is said as a toast). */
  readonly change: (method: ToolMethod, args: readonly unknown[], said?: string) => Promise<boolean>;
  readonly signIn: (target: SignInTarget, tool: Pick<ToolRow, 'id' | 'label'>) => Promise<void>;
} {
  const { home: client } = useBeluga();
  const { id, online } = factory;
  const state = useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => states.get(id) ?? NONE,
  );
  useEffect(() => {
    if (online && Date.now() - (askedAt.get(id) ?? 0) > FRESH_MS) void ask(client, id);
  }, [client, id, online]);

  const change = useCallback(
    async (method: ToolMethod, args: readonly unknown[], said?: string) => {
      try {
        await client.call(method, ...([id, ...args] as never));
        await ask(client, id);
        if (said) toast(client, said, 'success');
        return true;
      } catch (err) {
        toast(client, words(err), 'error');
        return false;
      }
    },
    [client, id],
  );

  const signIn = useCallback(
    async (target: SignInTarget, tool: Pick<ToolRow, 'id' | 'label'>) => {
      if (cantComeBack()) return toast(client, 'Sign in from the app on the computer that runs this Beluga: the page has to come back to it.', 'warn');
      wait(id, tool.id, true);
      try {
        const started = (await client.call('factory.tools.signIn', id, target, tool.id)) as ToolSignIn;
        if ('url' in started) {
          await openExternal(started.url);
          const until = Date.now() + WAIT_MS;
          while (Date.now() < until && rowIn(await ask(client, id), target, tool.id)?.state === 'sign-in') await new Promise((r) => setTimeout(r, LOOK_MS));
        }
        const now = rowIn(await ask(client, id), target, tool.id);
        toast(client, now?.state === 'ready' ? `Signed in to ${tool.label}` : `Didn’t hear back from ${tool.label}. Try again when you’re ready.`, now?.state === 'ready' ? 'success' : 'warn');
      } catch (err) {
        toast(client, words(err), 'error');
      } finally {
        wait(id, tool.id, false);
      }
    },
    [client, id],
  );
  return { ...state, change, signIn };
}
