import type { NotifyWhere, Sentinel, SentinelPatch } from '@beluga/core/sentinel/model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { Icon } from '../../components/Icon.js';
import { ProjectIcon } from '../../components/ProjectIcon.js';
import { Select } from '../../components/Select.js';
import { IconButton } from '../../components/ui.js';
import { useApp } from '../../lib/beluga.js';
import { computerWord } from '../../lib/os-words.js';
import { AccountsBanner } from '../place.js';
import { VariablesCard } from '../VariablesCard.js';
import { MAC_SCOPE } from '../sentinel-model.js';
import { useStepModels, withModel } from '../StepModels.js';
import { coatStyle } from '../bot/Creature.js';
import { useDark } from '../../lib/use-dark.js';
import { Days } from './Days.js';
import { Depth } from './Depth.js';
import { Keeps } from './Keeps.js';
import { Knows } from './Knows.js';
import { Story } from './Story.js';
import s from './inside.module.css';

/**
 * A sentinel's own page, beside its chat (docs/sentinel-bots.md): it tells you about itself. What it
 * does as a story, how the last weeks were, what it remembers, how far it may go, and a few plain
 * choices. Everything saves at once. The parts it is built from are one step further, Under the Hood.
 */
export function Inside({ item, save, close, onHood }: { item: Sentinel; save: (patch: SentinelPatch) => void; close: () => void; onHood: (part: 'steps' | 'runs' | 'memory' | 'limits', stepId?: string) => void }) {
  const me = botOf(item);
  const dark = useDark();
  return (
    <div className={s.inside} style={coatStyle(me.tint, dark)} data-testid="sentinel-inside">
      <header className={s.head}>
        <h2>About {me.name}</h2>
        <IconButton size="small" icon="x" label="Close Details" onClick={close} />
      </header>
      <div className={s.body}>
        <AccountsBanner item={item} save={save} />
        <Story item={item} save={save} onStep={(id) => onHood('steps', id)} />
        <Days item={item} />
        <Depth item={item} save={save} />
        <Knows item={item} save={save} />
        <Keeps item={item} save={save} onAll={() => onHood('memory')} />
        <Choices item={item} save={save} />
        <section className={s.block} aria-label="What I can use">
          <h3 className={s.title}>What I can use</h3>
          <VariablesCard item={item} />
        </section>
        <button type="button" className={s.hood} onClick={() => onHood('steps')}>
          <Icon name="wrench" size={13} />
          Under the Hood
          <span>every step, run and limit</span>
        </button>
      </div>
    </div>
  );
}

/** Where it works, who thinks, and how you hear of it. */
function Choices({ item, save }: { item: Sentinel; save: (patch: SentinelPatch) => void }) {
  const all = useApp((st) => st.projects);
  const projects = all.filter((p) => p.root && !p.error);
  const project = projects.find((p) => p.id === item.projectId);
  const { entries, valueOf, choiceOf } = useStepModels(item);
  const picks = new Set(item.steps.flatMap((x) => (x.kind === 'claude' ? [valueOf(x)] : [])));
  const [here, phone] = [item.notify === 'mac' || item.notify === 'both', item.notify === 'phone' || item.notify === 'both'];
  const { visits: v, voice } = botOf(item);
  const visits = v !== false;
  const tell = (mac: boolean, onPhone: boolean): void => save({ notify: (mac && onPhone ? 'both' : mac ? 'mac' : onPhone ? 'phone' : 'off') satisfies NotifyWhere });
  return (
    <section className={s.block} aria-label="A few choices">
      <div className={s.choice}>
        <span>I tell you</span>
        <div className={s.pills} role="group" aria-label="Where I tell you">
          <span className={s.pill} data-on="" data-fixed="">
            In our chat
          </span>
          <button type="button" className={s.pill} aria-pressed={visits} data-on={visits ? '' : undefined} title="I come into the corner of the window, with one line and what you can answer" onClick={() => save({ bot: { visits: !visits } })}>
            Swimming by
          </button>
          <button type="button" className={s.pill} aria-pressed={here} data-on={here ? '' : undefined} onClick={() => tell(!here, phone)}>
            On the {computerWord()}
          </button>
          <button type="button" className={s.pill} aria-pressed={phone} data-on={phone ? '' : undefined} onClick={() => tell(here, !phone)}>
            On your phone
          </button>
          <button type="button" className={s.pill} aria-pressed={Boolean(voice)} data-on={voice ? '' : undefined} title="I read the first lines aloud, with this computer’s voice" onClick={() => save({ bot: { voice: !voice } })}>
            Out loud
          </button>
        </div>
      </div>
      <div className={s.choice}>
        <span>I work in</span>
        <span className={s.pick}>
          {project ? <ProjectIcon id={project.id} name={project.name} size={16} /> : null}
          <Select label="Project" size="small" value={item.projectId ?? MAC_SCOPE} options={[{ value: MAC_SCOPE, label: 'Any project' }, ...projects.map((p) => ({ value: p.id, label: p.name }))]} onChange={(v) => save({ projectId: v === MAC_SCOPE ? null : v })} />
        </span>
      </div>
      {picks.size ? (
        <div className={s.choice}>
          <span>I think with</span>
          <Select label="Agent and model" size="small" value={picks.size === 1 ? [...picks][0]! : 'mixed'} placeholder="Several" options={entries} onChange={(v) => save({ steps: withModel(item.steps, choiceOf(v)) })} />
        </div>
      ) : null}
    </section>
  );
}
