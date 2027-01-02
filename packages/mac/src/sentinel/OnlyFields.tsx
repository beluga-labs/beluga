import { type OnlyIs, type OnlyWay, type Step, type StepOnly } from '@beluga/core/sentinel/model.js';
import { onlySentence } from '@beluga/core/sentinel/condition.js';
import { gateOf } from '@beluga/core/sentinel/agent-use.js';
import { labelOf, metricName } from '@beluga/core/sentinel/metrics.js';
import { TextInput } from '../components/FormSheet.js';
import { Select } from '../components/Select.js';
import { useDraft } from './use-draft.js';
import s from './sentinel.module.css';

/**
 * Only when something holds (docs/sentinel.md §1, "Only when"): a step's condition, as a sentence under
 * its name, and its controls. A step without one runs each time, or goes along with the one before it.
 */

type When = 'always' | StepOnly['when'];

const IS: ReadonlyArray<{ readonly value: OnlyIs; readonly label: string }> = [
  { value: 'under', label: 'is under' },
  { value: 'over', label: 'is over' },
  { value: 'is', label: 'is exactly' },
  { value: 'is-not', label: 'is not' },
];
const WAYS: ReadonlyArray<{ readonly value: OnlyWay; readonly label: string }> = [
  { value: 'down', label: 'goes down by more than' },
  { value: 'up', label: 'goes up by more than' },
  { value: 'any', label: 'changes by more than' },
];
const SINCE: ReadonlyArray<{ readonly value: Extract<StepOnly, { when: 'change' }>['since']; readonly label: string }> = [
  { value: 'previous', label: 'since the run before' },
  { value: 'day', label: 'since yesterday' },
  { value: 'week', label: 'since last week' },
  { value: 'month', label: 'since last month' },
];

/** The line under a step that says when it runs (none: each time). */
export function OnlyLine({ steps, index }: { steps: readonly Step[]; index: number }) {
  const step = steps[index]!;
  const gate = gateOf(steps, index);
  if (!gate) return null;
  return <p className={s.stepOnly}>{step.only ? onlySentence(step.only, steps) : `Goes along with “${gate.name}”`}</p>;
}

/** The numbers kept before a step: what its condition can look at. */
function numbersBefore(steps: readonly Step[], index: number): Array<{ value: string; label: string }> {
  const specs = steps.slice(0, index).flatMap((st) => (st.kind === 'measure' ? st.metrics : [])).filter((m) => m.kind !== 'output');
  return [...new Map(specs.map((m) => [metricName(m.name), m.label || labelOf(m.name)]))].map(([value, label]) => ({ value, label }));
}

export function OnlyFields({ steps, index, change }: { steps: readonly Step[]; index: number; change: (patch: Partial<Step>) => void }) {
  const only = steps[index]!.only;
  // The first step has nothing before it to look at.
  if (!index && !only) return null;
  const numbers = numbersBefore(steps, index);
  // One a whale keeps without naming it here stays as it is.
  const metrics = only && only.when !== 'found' && !numbers.some((n) => n.value === metricName(only.metric)) ? [...numbers, { value: metricName(only.metric), label: labelOf(only.metric) }] : numbers;
  const set = (next: StepOnly | undefined): void => change({ only: next } as Partial<Step>);
  const pick = (when: When): void => {
    const again = only?.again ? { again: only.again } : {};
    const metric = only && only.when !== 'found' ? only.metric : numbers[0]?.value;
    if (when === 'always') set(undefined);
    else if (when === 'found') set({ when, ...again });
    else if (metric) set(when === 'number' ? { when, metric, is: 'under', than: 0, ...again } : { when, metric, way: 'down', by: 20, percent: true, since: 'day', ...again });
  };
  const none = metrics.length ? undefined : 'Needs a Keep the numbers step before it';
  return (
    <>
      <div className={s.controlRow}>
        <span className={s.controlLabel}>Runs</span>
        <Select<When>
          label="When this step runs"
          size="small"
          value={only?.when ?? 'always'}
          options={[
            { value: 'always', label: gateOf(steps, index - 1) ? 'Along with the step before' : 'Every time' },
            { value: 'number', label: 'Only when a number is…', description: none ?? 'Under or over a limit you set', disabled: Boolean(none) },
            { value: 'change', label: 'Only when a number changes…', description: none ?? 'More than an amount, since an earlier run', disabled: Boolean(none) },
            { value: 'found', label: 'Only when something was found', description: 'The step before left something: not an empty list, 0 or nothing' },
          ]}
          onChange={pick}
        />
      </div>
      {only?.when === 'number' ? (
        <div className={s.controlRow}>
          <span className={s.controlLabel}>When</span>
          <Select label="Which number" size="small" value={metricName(only.metric)} options={metrics} onChange={(metric) => set({ ...only, metric })} />
          <Select<OnlyIs> label="How it compares" size="small" value={only.is} options={IS} onChange={(is) => set({ ...only, is })} />
          <Amount key={`${only.metric}:than`} value={only.than} label="The limit" set={(than) => set({ ...only, than })} />
        </div>
      ) : null}
      {only?.when === 'change' ? (
        <div className={s.controlRow}>
          <span className={s.controlLabel}>When</span>
          <Select label="Which number" size="small" value={metricName(only.metric)} options={metrics} onChange={(metric) => set({ ...only, metric })} />
          <Select<OnlyWay> label="Which way" size="small" value={only.way} options={WAYS} onChange={(way) => set({ ...only, way })} />
          <Amount key={`${only.metric}:by`} value={only.by} label="By more than" least={0} set={(by) => set({ ...only, by })} />
          <Select
            label="Percent or amount"
            size="small"
            value={only.percent ? 'percent' : 'amount'}
            options={[
              { value: 'percent', label: 'percent' },
              { value: 'amount', label: 'in all' },
            ]}
            onChange={(unit) => {
              const { percent: _p, ...rest } = only;
              set(unit === 'percent' ? { ...rest, percent: true } : rest);
            }}
          />
          <Select label="Since when" size="small" value={only.since} options={SINCE} onChange={(since) => set({ ...only, since })} />
        </div>
      ) : null}
      {only ? (
        <div className={s.controlRow}>
          <span className={s.controlLabel}>While it still holds</span>
          <Select
            label="While it still holds"
            size="small"
            value={only.again ?? 'once'}
            options={[
              { value: 'once', label: 'Stay quiet', description: 'Told once: again when it comes back, or after 14 days' },
              { value: 'every-run', label: 'Do it every run', description: 'For work to do each time, not for telling you' },
            ]}
            onChange={(v) => {
              const { again: _a, ...rest } = only;
              set((v === 'every-run' ? { ...rest, again: 'every-run' } : rest) as StepOnly);
            }}
          />
        </div>
      ) : null}
      {only ? <p className={s.hint}>When it doesn’t hold, this step and the ones that go along with it don’t run, and no agent is used. {'{{why}}'} in a text says what held.</p> : null}
    </>
  );
}

/** A number typed in; what isn't one puts the last one back. */
function Amount({ value, label, least, set }: { value: number; label: string; least?: number; set: (n: number) => void }) {
  const draft = useDraft(String(value), (text) => {
    const n = Number(text.trim().replace(',', '.'));
    if (text.trim() && Number.isFinite(n) && n !== value && (least === undefined || n >= least)) set(n);
  });
  return <TextInput className={s.amount} value={draft.text} onChange={draft.change} onBlur={draft.flush} inputMode="decimal" aria-label={label} />;
}
