import type { FactoryView } from '@beluga/shared/factory.js';
import { Button } from '../../components/ui.js';
import { Group, Row } from '../../dialogs/settings-controls.js';
import { useActions } from '../../lib/actions.js';
import { useApp, useBeluga } from '../../lib/beluga.js';

/** The whales that belong to the factory itself (docs/factory.md, The factory's own whales), of those you see. */
export function OwnWhales({ factory }: { readonly factory: FactoryView }) {
  const items = useApp((st) => st.sentinel.items);
  const { ui } = useBeluga();
  const actions = useActions();
  const own = items.filter((x) => x.from?.own && x.from.factory === factory.id);
  const open = (id: string): void => {
    ui.patch({ settings: undefined });
    actions.run({ type: 'view', view: { kind: 'sentinel_page', id } });
  };
  return (
    <Group title={`${factory.name}’s Own Whales`}>
      <div data-factory-own-whales>
        {own.length ? (
          own.map((x) => (
            <Row key={x.id} label={x.name} detail={x.paused ? 'Paused' : 'On'} name>
              <Button variant="quiet" onClick={() => open(x.id)}>
                Open
              </Button>
            </Row>
          ))
        ) : (
          <Row label="None Yet" detail={`Give it one of yours that lives there: Give to ${factory.name}… in its ••• menu. It then uses only the factory’s accounts and tools, and stays when people leave.`} />
        )}
      </div>
    </Group>
  );
}
