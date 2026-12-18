import { Icon } from '../../components/Icon.js';
import { Row, Section } from '../../layout/sidebar-parts.js';
import { useActions } from '../../lib/actions.js';
import { useBeluga } from '../../lib/beluga.js';
import { PersonAvatar } from '../../network/Avatars.js';
import { useFactories } from '../join/factories.js';
import { openFactoryPage } from '../page/open.js';

/**
 * People › Factories (BLG-1530), under your friends: each factory you're in with its members'
 * online dots, opening its People. Nothing while you're in no factory.
 */
export function FactoriesPeople() {
  const factories = useFactories();
  const actions = useActions();
  const { ui } = useBeluga();
  if (!factories.length) return null;
  return (
    <Section id="factories-people" title="Factories">
      {factories.map((f) => {
        const online = f.members.filter((m) => m.online).length;
        return (
          <Row
            key={f.id}
            icon={<Icon name="factory" size={13} />}
            label={f.name}
            detail={`${online} of ${f.members.length} online`}
            aria-label={`${f.name}, ${online} of ${f.members.length} online`}
            data-factory-people={f.id}
            trailing={
              <span style={{ display: 'inline-flex', gap: 2 }}>
                {f.members.slice(0, 5).map((m) => (
                  <PersonAvatar key={m.peerId} name={m.name} id={m.peerId} state={m.online ? 'online' : 'offline'} size={16} />
                ))}
              </span>
            }
            onClick={() => openFactoryPage(actions, ui, f.id, 'people')}
          />
        );
      })}
    </Section>
  );
}
