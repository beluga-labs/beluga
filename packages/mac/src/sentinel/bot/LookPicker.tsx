import * as Popover from '@radix-ui/react-popover';
import type { ReactNode } from 'react';
import { CREATURE_TINTS, PALETTES, SPECIES, SPECIES_LABEL } from '@beluga/shared/creature.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import type { Bot, Sentinel } from '@beluga/core/sentinel/model.js';
import { useSentinelActions } from '../use-sentinel.js';
import { Creature } from './Creature.js';
import s from './bot.module.css';

/** How a sentinel looks: which animal, and its colour. Each choice shows at once. */
export function LookPicker({ item, disabled, children }: { item: Sentinel; disabled?: boolean; children: ReactNode }) {
  const a = useSentinelActions();
  const me = botOf(item);
  const set = (bot: Partial<Bot>): void => void a.act(() => a.update(item.id, { bot }));
  if (disabled) return <>{children}</>;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>{children}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className={s.look} side="bottom" align="start" sideOffset={8} aria-label={`How ${me.name} looks`}>
          <div className={s.lookSpecies} role="radiogroup" aria-label="Animal">
            {SPECIES.map((species) => (
              <button key={species} type="button" role="radio" aria-checked={me.species === species} aria-label={SPECIES_LABEL[species]} title={SPECIES_LABEL[species]} className={s.lookOne} onClick={() => set({ species })}>
                <Creature bot={{ species, tint: me.tint }} size={52} still />
              </button>
            ))}
          </div>
          <div className={s.lookTints} role="radiogroup" aria-label="Colour">
            {CREATURE_TINTS.map((tint) => (
              <button key={tint} type="button" role="radio" aria-checked={me.tint === tint} aria-label={tint} title={tint.charAt(0).toUpperCase() + tint.slice(1)} className={s.lookTint} style={{ background: PALETTES[tint].body, borderColor: PALETTES[tint].line }} onClick={() => set({ tint })} />
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
