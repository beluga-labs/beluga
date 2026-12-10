import { type Options, query, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { claudeExecutable } from '../../claude-code.js';
import { modelStandIn } from './model-stand-in.js';
import { knownSkills, rememberSkills } from './native-copies.js';

/**
 * The skills this Claude Code has, for a run that hides its copies (native-copies.ts). Each run says
 * them when it begins, which is too late for that run: before the first one, a session of its own is
 * asked. It starts none of your servers or hooks, and no model hears of it.
 */

const ASK_MS = 10_000;
let asking: Promise<readonly string[] | undefined> | undefined;

/** Undefined: it can't say. */
export async function skillsOfClaude(skills: Pick<Options, 'plugins' | 'skills'>, where: { readonly cwd: string; readonly claudePath?: string; readonly env?: Readonly<Record<string, string | undefined>> }): Promise<readonly string[] | undefined> {
  const known = knownSkills();
  if (known) return known;
  asking ??= ask(skills, where).finally(() => (asking = undefined));
  return asking;
}

async function ask(skills: Pick<Options, 'plugins' | 'skills'>, { cwd, claudePath, env = process.env }: Parameters<typeof skillsOfClaude>[1]): Promise<readonly string[] | undefined> {
  const model = modelStandIn();
  let session: ReturnType<typeof query> | undefined;
  const timer = setTimeout(() => session?.close(), ASK_MS);
  try {
    const url = await model.url;
    session = query({ prompt: oneMessage(), options: { ...skills, cwd, settingSources: ['user'], mcpServers: {}, strictMcpConfig: true, settings: { disableAllHooks: true }, persistSession: false, env: { ...env, ANTHROPIC_BASE_URL: url }, ...claudeExecutable(claudePath) } });
    for await (const msg of session) {
      if (msg.type !== 'system' || msg.subtype !== 'init') continue;
      rememberSkills(msg.skills);
      break;
    }
  } catch {
    // It can't say now: the run lists them all, and says them for the next one.
  } finally {
    clearTimeout(timer);
    session?.close();
    model.close();
  }
  return knownSkills();
}

async function* oneMessage(): AsyncGenerator<SDKUserMessage> {
  yield { type: 'user', message: { role: 'user', content: 'Say nothing.' }, parent_tool_use_id: null, session_id: '' } as SDKUserMessage;
}
