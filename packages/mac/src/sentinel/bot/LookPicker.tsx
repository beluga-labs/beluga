import * as Popover from '@radix-ui/react-popover';
import { type ReactNode, useState } from 'react';
import { CREATURE_TINTS, SPECIES, SPECIES_LABEL, SPECIES_TINT, WEARS, WEARS_LABEL } from '@beluga/shared/creature.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import type { Bot, Sentinel } from '@beluga/core/sentinel/model.js';
import { Button, Segmented } from '../../components/ui.js';
import { useDark } from '../../lib/use-dark.js';
import { useSentinelActions } from '../use-sentinel.js';
import { Creature, swatchOf } from './Creature.js';
import s from './bot.module.css';

type Part = 'animal' | 'wears';
const PARTS: ReadonlyArray<{ readonly value: Part; readonly label: string }> = [
  { value: 'animal', label: 'Animal' },
  { value: 'wears', label: 'Wears' },
];
const other = <T,>(all: readonly T[], now: T): T => {
  const rest = all.filter((x) => x !== now);
  return rest[Math.floor(Math.random() * rest.length)]!;
};
/** Another look altogether; something on every third time, so most stay as they are. */
export const surprise = (now: Pick<Bot, 'species' | 'tint'>): Pick<Bot, 'species' | 'tint' | 'wears'> => ({ species: other(SPECIES, now.species), tint: other(CREATURE_TINTS, now.tint), wears: Math.random() < 0.34 ? other(WEARS, 'nothing') : 'nothing' });
const title = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

/** How a sentinel looks: which animal, its colour, and what it has on. An animal comes in its own colour, and takes any other. Each choice shows at once. */
export function LookPicker({ item, disabled, children }: { item: Sentinel; disabled?: boolean; children: ReactNode }) {
  const a = useSentinelActions();
  const dark = useDark();
  const me = botOf(item);
  const [part, setPart] = useState<Part>('animal');
  const set = (bot: Partial<Bot>): void => void a.act(() => a.update(item.id, { bot }));
  if (disabled) return <>{children}</>;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className={s.look} side="bottom" align="start" sideOffset={8} aria-label={`How ${me.name} looks`}>
          <div className={s.lookHead}>
            <Segmented<Part> size="small" label="What to change" value={part} options={PARTS} onChange={setPart} />
            <Button size="small" variant="quiet" icon="refresh" onClick={() => set(surprise(me))}>
              Surprise Me
            </Button>
          </div>
          <div className={s.lookSpecies} role="radiogroup" aria-label={part === 'animal' ? 'Animal' : 'What it wears'}>
            {part === 'animal'
              ? SPECIES.map((species) => (
                  <button key={species} type="button" role="radio" aria-checked={me.species === species} aria-label={SPECIES_LABEL[species]} title={SPECIES_LABEL[species]} className={s.lookOne} onClick={() => set({ species, tint: SPECIES_TINT[species] })}>
                    {/* Each in its own colour, the chosen one in yours. */}
                    <Creature bot={{ species, tint: me.species === species ? me.tint : SPECIES_TINT[species] }} size={70} still />
                  </button>
                ))
              : WEARS.map((wears) => (
                  <button key={wears} type="button" role="radio" aria-checked={(me.wears ?? 'nothing') === wears} aria-label={WEARS_LABEL[wears]} title={WEARS_LABEL[wears]} className={s.lookOne} onClick={() => set({ wears })}>
                    <Creature bot={{ species: me.species, tint: me.tint, wears }} size={70} still />
                  </button>
                ))}
          </div>
          <div className={s.lookTints} role="radiogroup" aria-label="Colour">
            {CREATURE_TINTS.map((tint) => (
              <button key={tint} type="button" role="radio" aria-checked={me.tint === tint} aria-label={tint} title={title(tint)} className={s.lookTint} style={swatchOf(tint, dark)} onClick={() => set({ tint })} />
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
