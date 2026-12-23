import type { ClaudeStep, ModelChoice } from '@beluga/core/sentinel/model.js';
import { AGENTS, type FactoryAgent, type FactoryView, type RunsWith, runsWithWords } from '@beluga/shared/factory.js';
import { LOCAL_RUNTIME } from '@beluga/shared/local-endpoints.js';
import type { RuntimeModel } from '@beluga/shared/agent-runtimes.js';
import type { SelectEntry, SelectOption } from '../components/select-parts.js';
import { accountGroups, localRows } from '../factory/item/account-model.js';
import { keyOf } from '../factory/item/runs-with-model.js';
import { agentFields, stepAgentChoice } from './sentinel-model.js';

/**
 * The models a sentinel's step can pick (docs/sentinel.md, Models and fallbacks): on this computer
 * your agents, as everywhere; on a factory your own accounts there, the factory's, and its local
 * models. One pop-up value per choice. Pure.
 */

export interface StepModels {
  readonly entries: readonly SelectEntry<string>[];
  readonly valueOf: (choice: ModelChoice) => string;
  readonly choiceOf: (value: string) => ModelChoice;
}

/** What a step's fields become when it picks this ('' : its default). */
export const choiceFields = (choice: ModelChoice): Pick<ClaudeStep, 'runtime' | 'model' | 'runsWith'> => ({ runtime: choice.runtime, model: choice.model, runsWith: choice.runsWith });

/** On this computer: `useAgentEntries`' list, as the steps always had. */
export const modelsHere = (entries: readonly SelectEntry<string>[]): StepModels => ({
  entries,
  valueOf: stepAgentChoice,
  choiceOf: (value) => {
    const { runtime, model } = agentFields(value);
    return { ...(runtime ? { runtime } : {}), ...(model ? { model } : {}) };
  },
});

const LABEL: Readonly<Record<FactoryAgent, string>> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };
const valueFor = (runsWith: RunsWith, model = ''): string => `${keyOf(runsWith)}|${runsWith.kind === 'local' ? '' : model}`;

/** On a factory. `runsWith`: what the sentinel was made to run with, the default of its steps. `used`: choices to list even when the factory has them no more. */
export function modelsOn(factory: FactoryView, models: (agent: FactoryAgent) => readonly RuntimeModel[], runsWith: RunsWith | undefined, used: readonly ModelChoice[]): StepModels {
  const choices = new Map<string, ModelChoice>();
  const option = (choice: ModelChoice & { readonly runsWith: RunsWith }, label: string, more: Partial<SelectOption<string>> = {}): SelectOption<string> => {
    const value = valueFor(choice.runsWith, choice.model);
    choices.set(value, choice);
    return { value, label, ...more };
  };
  const local = localRows(factory).map((r) => option({ runtime: LOCAL_RUNTIME, model: r.label, runsWith: r.runsWith }, r.label, { icon: 'factory', ...(r.why ? { description: r.why } : r.note ? { description: r.note } : {}) }));
  const accounts = AGENTS.flatMap((agent) =>
    accountGroups(factory, agent).flatMap((g): SelectEntry<string>[] => {
      // An account that isn't there is one greyed row for yours (you can sign in), and no row for the factory's.
      if (g.why && !g.signIn) return [];
      const section = g.account === 'mine' ? `Your ${LABEL[agent]} on ${factory.name}` : g.label;
      if (g.why) return agent === 'opencode' ? [] : [{ section, options: [{ value: `off:${g.key}`, label: LABEL[agent], disabled: true, description: `${g.why}: sign in on its page, under Accounts` }] }];
      // The closed button says whose account, as two steps in a row may both be Claude.
      const whose = g.account === 'mine' ? `Your ${LABEL[agent]}` : g.label;
      const own = models(agent).filter((m) => m.value);
      return [{ section, options: [option({ runtime: agent, runsWith: g.runsWith }, LABEL[agent], { short: whose, description: 'Its own default model' }), ...own.map((m) => option({ runtime: agent, model: m.value, runsWith: g.runsWith }, `${LABEL[agent]} · ${m.label}`, { short: `${whose} · ${m.label}` }))] }];
    }),
  );
  const valueOf = (c: ModelChoice): string => {
    if (c.runsWith) return valueFor(c.runsWith, c.model);
    if (!c.runtime && !c.model) return '';
    // Named by your agent, without an account: the factory finds it as this does.
    const found = [...choices].find(([, x]) => x.runtime === (c.runtime ?? 'claude') && (x.model ?? '') === (c.model ?? ''));
    return found?.[0] ?? `named:${c.runtime ?? 'claude'}|${c.model ?? ''}`;
  };
  const gone = used.flatMap((c): SelectOption<string>[] => {
    const value = valueOf(c);
    if (!value || choices.has(value)) return [];
    choices.set(value, c);
    return [{ value, label: c.model ?? (c.runsWith?.kind === 'local' ? c.runsWith.model : LABEL[(c.runtime ?? 'claude') as FactoryAgent]) ?? 'Its model', description: `${factory.name} doesn’t have it now` }];
  });
  return {
    entries: [
      { value: '', label: 'Same as this sentinel', description: runsWith ? runsWithWords(runsWith, factory).replace('Its owner’s', 'Your') : `Your own sign-in on ${factory.name}, else what it has` },
      ...(local.length ? [{ section: `Local models on ${factory.name}`, options: local }] : []),
      ...accounts,
      ...(gone.length ? [{ section: 'Not there now', options: gone }] : []),
    ],
    valueOf,
    choiceOf: (value) => choices.get(value) ?? {},
  };
}
