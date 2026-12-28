import { type BlockGroup, type Block, type Fix, type PlaceView, grouped } from '@beluga/core/sentinel/needs.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import type { FactoryView } from '@beluga/shared/factory.js';
import { Button } from '../../components/ui.js';
import { useFactories } from '../../factory/join/factories.js';
import { useFactoryTools } from '../../factory/page/use-factory-tools.js';
import { CareButton } from '../../factory/page/care.js';
import { openFactorySettings } from '../../factory/settings/open-settings.js';
import { useApp, useBeluga } from '../../lib/beluga.js';
import { Portable } from '../Portable.js';
import { useSentinelActions } from '../use-sentinel.js';
import s from './places.module.css';

/** What keeps whales from running at a place, a line for each thing to fix with its one button. `one`: a whale's own page, so it isn't named. */
export function Blocks({ place, blocks, one }: { place: PlaceView; blocks: readonly Block[]; one?: Sentinel }) {
  const items = useApp((st) => st.sentinel.items);
  const factory = useFactories().find((f) => f.id === place.id);
  const groups = grouped(blocks);
  const fixes = groups.filter((g) => g.sure && g.fix);
  const stay = groups.filter((g) => g.sure && !g.fix);
  const may = groups.filter((g) => !g.sure);
  const row = (g: BlockGroup) => <Group key={g.key} group={g} whales={items.filter((x) => g.blocks.some((b) => b.whale === x.id))} factory={factory} named={!one} />;
  return (
    <div className={s.blocks} data-blocks={place.name}>
      {fixes.map(row)}
      {stay.length && !one ? <div className={s.may}>Nothing to fix. They run at another place:</div> : null}
      {stay.map(row)}
      {may.length ? <div className={s.may}>May need something. They still run there:</div> : null}
      {may.map(row)}
    </div>
  );
}

function Group({ group, whales, factory, named }: { group: BlockGroup; whales: readonly Sentinel[]; factory: FactoryView | undefined; named: boolean }) {
  // The same reason for all of them is said once.
  const why = group.blocks[0]!.why;
  const names = whales.map((x) => x.name);
  return (
    <div className={s.block} data-block={group.kind}>
      <div className={s.blockText}>
        <div className={s.why}>{why}.</div>
        {named && names.length ? (
          <div className={s.names} translate="no" title={names.join(', ')}>
            {names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ')}
          </div>
        ) : null}
      </div>
      {group.fix ? <FixButton fix={group.fix} factory={factory} whale={whales[0]} /> : null}
    </div>
  );
}

function FixButton({ fix, factory, whale }: { fix: Fix; factory: FactoryView | undefined; whale: Sentinel | undefined }) {
  const { ui } = useBeluga();
  const a = useSentinelActions();
  if (fix.do === 'files') return whale ? <Portable item={whale} /> : null;
  if (fix.do === 'model') return whale ? <Button size="small" onClick={() => a.openDetails(whale.id)}>Pick Another Model…</Button> : null;
  // On the whale's own page the choice is right above.
  if (fix.do === 'places') return whale ? <Button size="small" variant="quiet" onClick={() => a.openDetails(whale.id)}>Change…</Button> : null;
  if (!factory) return null;
  if (fix.do === 'tool') return <ToolFix fix={fix} factory={factory} />;
  const admin = factory.you.role === 'admin';
  const page = (label: string, side: 'mine' | 'shared') => (
    <Button size="small" onClick={() => openFactorySettings(ui, factory.id, side)}>
      {label}
    </Button>
  );
  if (fix.do === 'chrome' && (fix.how !== 'install' || admin)) return fix.how === 'install' ? page('Install Chrome…', 'shared') : <CareButton factory={factory} fix={{ do: 'chrome' }} />;
  if (fix.do === 'tool-add') return page(`Add ${fix.label}…`, 'mine');
  if (fix.do === 'agent') return page('Sign In…', 'mine');
  // The rest is the factory's: its admins change it.
  if (!admin) return <span className={s.ask}>An admin of {factory.name} can</span>;
  return page(fix.do === 'project' ? 'Add the Project…' : fix.do === 'variable' ? 'Set It…' : fix.do === 'program' ? 'Install It…' : 'Update Beluga…', 'shared');
}

function ToolFix({ fix, factory }: { fix: Extract<Fix, { do: 'tool' }>; factory: FactoryView }) {
  const { ui } = useBeluga();
  const { waiting, signIn, change } = useFactoryTools(factory);
  if (fix.how === 'sign-in') {
    const busy = waiting.has(fix.tool);
    return (
      <Button size="small" disabled={busy} onClick={() => void signIn('mine', { id: fix.tool, label: fix.label })}>
        {busy ? 'Waiting for You…' : `Sign In to ${fix.label}…`}
      </Button>
    );
  }
  if (fix.how === 'on') return <Button size="small" onClick={() => void change('factory.tools.setOn', ['mine', fix.tool, true], `${fix.label} is on`)}>Turn On</Button>;
  return <Button size="small" onClick={() => openFactorySettings(ui, factory.id, 'mine')}>{fix.how === 'values' ? 'Set Its Key…' : 'Look at It…'}</Button>;
}
