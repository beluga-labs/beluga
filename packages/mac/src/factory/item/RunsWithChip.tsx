import { useState, useSyncExternalStore } from 'react';
import { Icon } from '../../components/Icon.js';
import { ActionsDropdown, type ActionItem } from '../../components/SpecMenu.js';
import { Tip, cx } from '../../components/ui.js';
import { FactorySheets } from '../page/FactorySheets.js';
import { type RunsWithChoice, defaultChoice, runsWithChoices } from './runs-with-model.js';
import { useFactoryHere } from './use-factory-item.js';
import s from '../../chat/composer.module.css';

/**
 * Runs With (BLG-1529), beside the model in the box, only on a factory: My Claude, My Codex, My
 * OpenCode, the factory's own subscriptions and keys, and each local model on it. One that can't run
 * is greyed with why (Not signed in there: Sign In…). The pick is kept per factory on this Mac.
 */

const KEY = (factory: string): string => `beluga.factory.runsWith.${factory}`;
const listeners = new Set<() => void>();
const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const read = (factory: string): string | null => {
  try {
    return localStorage.getItem(KEY(factory));
  } catch {
    return null;
  }
};
function pick(factory: string, key: string): void {
  try {
    localStorage.setItem(KEY(factory), key);
  } catch {
    // A full or closed storage keeps the pick for this run only.
  }
  for (const l of [...listeners]) l();
}

const GROUPS: ReadonlyArray<RunsWithChoice['group']> = ['mine', 'subscription', 'key', 'local'];

export function FactoryRunsWith() {
  const factory = useFactoryHere();
  const stored = useSyncExternalStore(subscribe, () => (factory ? read(factory.id) : null));
  const [signingIn, setSigningIn] = useState(false);
  if (!factory) return null;
  const choices = runsWithChoices(factory);
  const chosen = choices.find((c) => c.key === stored && !c.why) ?? defaultChoice(choices);
  // One group after another (your sign-ins, its own, its keys, its local models), a line between.
  const items: ActionItem[] = GROUPS.flatMap((group, gi) =>
    choices
      .filter((c) => c.group === group)
      .map(
        (c, i): ActionItem => ({
          label: c.why ? `${c.label} · ${c.why}: Sign In…` : c.label,
          checked: c.key === chosen?.key,
          ...(i === 0 && gi > 0 ? { separate: true } : {}),
          onSelect: () => (c.why ? setSigningIn(true) : pick(factory.id, c.key)),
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
