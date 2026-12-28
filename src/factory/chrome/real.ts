import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { totalmem } from 'node:os';
import { type Options, type Query, query } from '@anthropic-ai/claude-agent-sdk';
import { claudeExecutable } from '../../agent/claude-code.js';
import { browsersIn } from '../../agent/runtime/claude/chrome-here.js';
import { localChromeIds } from '../../agent/runtime/claude/chrome-local-ids.js';
import { shortCallSpawn } from '../../agent/runtime/claude/claude-process.js';
import { spawn } from '../../core/proc.js';
import { ownGroup } from '../../core/process-tree.js';
import { type ControlChannel, sdkMcpCall } from '../../mcp-apps/adapters/sdk-mcp-call.js';
import { freeLoopbackPort, running, startXvnc, waitForPort, writePasswords } from '../../machines/desktop/host.js';
import { findProgram } from '../../machines/setup.js';
import type { HomeOwner } from '../member-home.js';
import type { ChromePorts } from './chromes.js';
import { chromeEnv, socketsOf } from './model.js';

/** This computer's real Chromes: their programs, their screens and the look at their Claude account. */

const ACCOUNT_MS = 14_000;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms).unref());

/**
 * The browsers connected to a Claude account, as Claude Code itself lists them: a session that is given
 * no message, so no model runs and no page is touched. `env`: how it signs in as that account.
 */
export async function connectedBrowsers(env: Readonly<Record<string, string>>, claudePath?: string): Promise<readonly string[]> {
  const idle = (async function* () {
    await new Promise(() => undefined);
  })() as AsyncIterable<never>;
  const options: Options = { cwd: process.cwd(), settingSources: [], extraArgs: { chrome: null }, env: { ...process.env, ...env }, ...claudeExecutable(claudePath), ...shortCallSpawn() };
  const session = query({ prompt: idle, options }) as Query & ControlChannel;
  try {
    const until = Date.now() + ACCOUNT_MS;
    let seen: readonly string[] = [];
    while (Date.now() < until && !seen.length) {
      await sleep(1_000);
      const answer = await Promise.race([sdkMcpCall(session, 'claude-in-chrome', 'list_connected_browsers', {}).catch(() => undefined), sleep(4_000).then(() => undefined)]);
      const text = answer && !answer.isError ? answer.content.map((c) => ('text' in c && typeof c.text === 'string' ? c.text : ''))[0] : undefined;
      seen = (text === undefined ? undefined : browsersIn(text))?.map((b) => b.deviceId) ?? [];
    }
    return seen;
  } finally {
    session.close();
  }
}

export function realChromePorts(deps: { /** How this owner's own Claude there signs in; undefined: they have none there. */ readonly claudeEnv: (owner: HomeOwner) => Readonly<Record<string, string>> | undefined; readonly changed: () => void }): ChromePorts {
  return {
    find: (program) => findProgram(program),
    exists: existsSync,
    claude: () => claudeExecutable().pathToClaudeCodeExecutable ?? findProgram('claude'),
    freePort: freeLoopbackPort,
    writePasswords,
    startXvnc,
    startOn: (program, args, display, home) => {
      const child = spawn(program, [...args], { stdio: 'ignore', detached: ownGroup(), env: chromeEnv(process.env, home, display), cwd: home, windowsHide: true });
      // Asked to close, not killed: Chrome writes its cookies as it goes.
      return { ...running(child, Promise.resolve(display)), kill: () => void child.kill('SIGTERM') };
    },
    waitForPort,
    ids: (owner) => localChromeIds(socketsOf(owner)),
    account: async (owner) => {
      const env = deps.claudeEnv(owner);
      return env ? connectedBrowsers(env) : 'none';
    },
    random: (n) => randomBytes(n),
    totalMemory: totalmem,
    linux: process.platform === 'linux',
    now: Date.now,
    changed: deps.changed,
  };
}
