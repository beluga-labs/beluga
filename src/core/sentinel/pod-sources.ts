import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { defaultAgentOf } from '../../protocol.js';
import { agentName } from '../../shared/agent-label.js';
import { needIssues } from '../issues/registry.js';
import { readPowerSource } from '../power-source.js';
import type { Session } from '../session.js';
import { type AppState, busyChannels } from '../store.js';
import type { Digest } from './pod-agent.js';
import type { PodSources } from './pod.js';
import { type OpenPull, type Signals } from './offers.js';

/**
 * Where the pod's offers come from on this computer (docs/privacy.md, Offers on the pod page): what
 * you wrote to your agents lately, your open pull requests, and of each project its script names and
 * workflow names. No source, no other file, no variable. Counting stays here; only the look, when
 * it may run, gives the digest to your own agent.
 */

const DAY = 86_400_000;
const LOOK_BACK = 14 * DAY;
const ASKED_MOST = 400;
const LINE = 160;
const POWER_FRESH = 5 * 60_000;

const json = async (file: string): Promise<unknown> => {
  try {
    return JSON.parse(await readFile(file, 'utf8')) as unknown;
  } catch {
    return undefined;
  }
};

/** What you wrote yourself, newest first, one line each. Not what a whale or another agent sent. */
export function askedLately(state: Pick<AppState, 'log' | 'selfId'>, now: number): Signals['asked'] {
  const out: Array<{ text: string; at: number }> = [];
  for (let i = state.log.length - 1; i >= 0 && out.length < ASKED_MOST; i--) {
    const l = state.log[i]!;
    if (l.type !== 'chat' || l.byAgent || l.from !== state.selfId || now - l.ts > LOOK_BACK) continue;
    // Only what you say to your agents: never what you write to people.
    if (!/^(?:ws:|mac:|sentinel-chat:)/.test(l.channel ?? '')) continue;
    const text = l.text.replace(/\s+/g, ' ').trim().slice(0, LINE);
    if (text) out.push({ text, at: l.ts });
  }
  return out;
}

export function podSources(session: Session): PodSources {
  const { store } = session;
  let power = { at: 0, saving: true };
  const readPower = (): void => {
    const at = Date.now();
    if (at - power.at < POWER_FRESH) return;
    power = { ...power, at };
    void readPowerSource().then(
      (p) => (power = { at, saving: p.battery || p.lowPower }),
      () => (power = { at, saving: true }),
    );
  };
  const real = () => store.getState().projects.filter((p) => p.root && !p.error && !p.scratch);
  const pulls = async (): Promise<OpenPull[]> => {
    const all = await Promise.all(
      real().filter((p) => p.github).slice(0, 12).map(async (p) => {
        try {
          const got = await needIssues(session).pulls(p.id);
          return got.kind === 'github' ? got.pulls.filter((x) => !x.draft).map((x) => ({ number: x.number, title: x.title, project: p.name, since: x.createdAt })) : [];
        } catch {
          return [];
        }
      }),
    );
    return all.flat();
  };
  return {
    // Your default agent, on your own sign-in: the one whose week is looked at below.
    complete: () => {
      const agent = defaultAgentOf(store.getState().self);
      const on = session.answerOn(agent);
      return on && { complete: on.complete, label: agentName(agent) };
    },
    look: () => {
      const st = store.getState();
      const agent = defaultAgentOf(st.self);
      const own = st.self?.usages?.find((u) => u.agent.runtime === agent.runtime) ?? (agent.runtime === 'claude' ? st.self?.usage : undefined);
      readPower();
      return { on: st.prefs.podLooks, usage: own, busy: busyChannels(st.log).size > 0, saving: st.powerSaving || power.saving, projects: real().length };
    },
    signals: async () => {
      const st = store.getState();
      const now = Date.now();
      return { now, asked: askedLately(st, now), pulls: await pulls(), jobs: st.sentinel.items.map((s) => [s.name, ...s.steps.map((x) => x.name)].join(', ')) };
    },
    digest: async (signals): Promise<Digest> => ({
      projects: await Promise.all(
        real().slice(0, 20).map(async (p) => {
          const pkg = (await json(path.join(p.root, 'package.json'))) as { scripts?: unknown } | undefined;
          const flows = await readdir(path.join(p.root, '.github', 'workflows')).catch(() => [] as string[]);
          return { name: p.name, scripts: pkg?.scripts && typeof pkg.scripts === 'object' ? Object.keys(pkg.scripts).slice(0, 25) : [], workflows: flows.slice(0, 15) };
        }),
      ),
      asked: signals.asked.map((a) => a.text),
      jobs: signals.jobs,
      pulls: signals.pulls.map((p) => `${p.project} #${p.number} ${p.title}`),
    }),
  };
}
