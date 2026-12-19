import { useState, useSyncExternalStore } from 'react';
import type { FactoryView } from '@beluga/shared/factory.js';
import { Icon } from '../../components/Icon.js';
import { ActionsDropdown, type ActionItem } from '../../components/SpecMenu.js';
import { Tip, cx } from '../../components/ui.js';
import { FactorySheets } from '../page/FactorySheets.js';
import { type RunsWithChoice, chosenChoice, runsWithChoices } from './runs-with-model.js';
import { keepPick, readPick, subscribePick } from './runs-with-pick.js';
import { useFactoryHere } from './use-factory-item.js';
import s from '../../chat/composer.module.css';

/**
 * Runs With (BLG-1529), beside the model in the box, only on a factory: My Claude, My Codex, My
 * OpenCode, the factory's own subscriptions and keys, and each local model on it. One that can't run
 * is greyed with why (Not signed in there: Sign In…). The pick is kept per factory on this Mac and
 * sent with each work started there (runs-with-pick.ts); New Plan and New Sentinel show it too.
 */

const GROUPS: ReadonlyArray<RunsWithChoice['group']> = ['mine', 'subscription', 'key', 'local'];

export function FactoryRunsWith({ picked }: { readonly picked?: FactoryView } = {}) {
  const factory = useFactoryHere() ?? picked;
  return factory ? <RunsWithPicker factory={factory} /> : null;
}

/** The Runs With picker for work started on `factory` (the box, New Plan, New Sentinel). */
export function RunsWithPicker({ factory }: { readonly factory: FactoryView }) {
  const stored = useSyncExternalStore(subscribePick, () => readPick(factory.id));
  const [signingIn, setSigningIn] = useState(false);
  const choices = runsWithChoices(factory);
  const chosen = chosenChoice(choices, stored);
  // One group after another (your sign-ins, its own, its keys, its local models), a line between.
  const items: ActionItem[] = GROUPS.flatMap((group, gi) =>
    choices
      .filter((c) => c.group === group)
      .map(
        (c, i): ActionItem => ({
          label: c.why ? `${c.label} · ${c.why}: Sign In…` : c.label,
          checked: c.key === chosen?.key,
          ...(i === 0 && gi > 0 ? { separate: true } : {}),
          onSelect: () => (c.why ? setSigningIn(true) : keepPick(factory.id, c.key)),
        }),
      ),
  );
  return (
    <>
      {signingIn ? <FactorySheets factory={factory} sheet="signIns" close={() => setSigningIn(false)} /> : null}
      <ActionsDropdown items={items}>
        <button type="button" className={cx(s.chip)} aria-label={`Runs with ${chosen?.label ?? 'nothing yet'}`} data-runs-with={chosen?.key ?? ''}>
          <Tip label={`What this runs with on ${factory.name}`}>
            <span className={s.chipLabel}>
              <Icon name="key" size={11} /> {chosen?.label ?? 'Pick what it runs with'}
            </span>
          </Tip>
          <Icon name="chevronDown" size={9} />
        </button>
      </ActionsDropdown>
    </>
  );
}
