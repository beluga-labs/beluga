import { LOW_BANDWIDTH_PAUSES } from '@beluga/shared/low-bandwidth.js';
import { Icon } from '../components/Icon.js';
import { ActionsDropdown } from '../components/SpecMenu.js';
import { Button } from '../components/ui.js';
import { toast, useApp, useBeluga } from '../lib/beluga.js';
import s from './low-bandwidth-bar.module.css';

/** Above the message box while low-bandwidth mode is on, with a way to turn it off for a time. */
export function LowBandwidthBar() {
  const { client } = useBeluga();
  const on = useApp((st) => st.lowBandwidth ?? false);
  if (!on) return null;
  const set = (prefs: Parameters<typeof client.api.session.setPrefs>[0]): void => void client.api.session.setPrefs(prefs).catch((err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error'));
  return (
    <div className={s.bar} role="status" data-low-bandwidth>
      <Icon name="gauge" size={13} />
      <span className={s.words}>Slow internet: one agent at a time</span>
      <ActionsDropdown
        items={[
          ...LOW_BANDWIDTH_PAUSES.map((p) => ({ label: p.label, onSelect: () => set({ lowBandwidthOffUntil: Date.now() + p.ms }) })),
          { label: 'Always', separate: true, onSelect: () => set({ lowBandwidth: 'off', lowBandwidthOffUntil: null }) },
        ]}
      >
        <Button size="small">Turn Off</Button>
      </ActionsDropdown>
    </div>
  );
}
