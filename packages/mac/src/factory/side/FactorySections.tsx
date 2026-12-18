import type { FactoryView } from '@beluga/shared/factory.js';
import { Icon } from '../../components/Icon.js';
import { Row, Section } from '../../layout/sidebar-parts.js';
import { useActions } from '../../lib/actions.js';
import { useApp, useBeluga } from '../../lib/beluga.js';
import { paneOf } from '../../machines/pane-model.js';
import { useRemoteSources } from '../../machines/use-remote.js';
import { useFactories } from '../join/factories.js';
import { factoryLine } from '../join/factory-words.js';
import { openFactoryPage, useOpenItem } from '../page/open.js';
import { youIn } from '../page/page-model.js';

/**
 * A factory in the sidebar (BLG-1530): its own section with the factory's row (opening its page),
 * your own work there under it, and Everyone's (its page). Nothing while you're in no factory.
 */
export function FactorySections() {
  const factories = useFactories();
  return (
    <>
      {factories.map((f) => (
        <FactorySection key={f.id} factory={f} />
      ))}
    </>
  );
}

interface MineThere {
  readonly id: string;
  readonly title: string;
  readonly kind: 'chat' | 'worktree';
}

/** Your chats and worktrees there: the factory's own list, and chats you started there it doesn't list yet. */
function useMineThere(factory: FactoryView): readonly MineThere[] {
  const self = useApp((st) => st.network.self?.peerId);
  const you = youIn(factory, self);
  const sources = useRemoteSources();
  const listed = new Set(factory.items.map((it) => it.item.id));
  const owned = factory.items.flatMap((it) => (it.owned.owner === you && (it.item.kind === 'chat' || it.item.kind === 'worktree') ? [{ id: it.item.id, title: it.title, kind: it.item.kind }] : []));
  const snapshot = sources.find((src) => factory.id.startsWith(src.machine.id))?.snapshot;
  const started = (snapshot?.projects ?? []).flatMap((p) => p.workspaces.filter((w) => w.kind === 'chat' && !listed.has(w.id)).map((w) => ({ id: w.id, title: w.name, kind: 'chat' as const })));
  return [...owned, ...started];
}

function FactorySection({ factory }: { readonly factory: FactoryView }) {
  const actions = useActions();
  const { ui } = useBeluga();
  const open = useOpenItem(factory);
  const mine = useMineThere(factory);
  const at = useApp((st) => {
    const { machine, view } = paneOf(st.view);
    if (st.view.kind === 'factory') return `page:${st.view.id}`;
    return machine && view.kind === 'workspace' ? view.id : undefined;
  });
  return (
    <Section id={`factory:${factory.id}`} title="Factory">
      <div role="group" aria-label={`Factory ${factory.name}`} data-factory-side={factory.id}>
        <Row icon={<Icon name="factory" size={13} />} label={factory.name} detail={factoryLine(factory)} selected={at === `page:${factory.id}`} onClick={() => openFactoryPage(actions, ui, factory.id)} />
        {mine.map((w) => (
          <Row key={w.id} indent={1} icon={<Icon name={w.kind === 'chat' ? 'chat' : 'branch'} size={13} />} label={w.title} selected={at === w.id} {...(open ? { onClick: () => open(w.id) } : {})} />
        ))}
        <Row indent={1} icon={<Icon name="people" size={13} />} label="Everyone’s" detail={`Everyone’s chats, plans and queue on ${factory.name}`} onClick={() => openFactoryPage(actions, ui, factory.id)} />
      </div>
    </Section>
  );
}
