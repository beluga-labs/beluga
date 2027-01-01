import type { LowBandwidth } from '@beluga/shared/low-bandwidth.js';
import { wakeWords } from '../layout/attention-model.js';
import { useApi, useApp } from '../lib/beluga.js';
import { Group, Row, Select } from './settings-controls.js';

const OPTIONS: ReadonlyArray<{ value: LowBandwidth; label: string }> = [
  { value: 'off', label: 'Off' },
  { value: 'auto', label: 'Auto' },
  { value: 'on', label: 'On' },
];

/** Settings › Advanced › Limits: low-bandwidth mode (core/low-bandwidth). */
export function LowBandwidthSettings() {
  const api = useApi();
  const mode = useApp((st) => st.prefs.lowBandwidth ?? 'auto');
  const until = useApp((st) => st.prefs.lowBandwidthOffUntil);
  const paused = mode !== 'off' && until !== undefined && until > Date.now();
  return (
    <Group title="Slow internet">
      <Row label="Low-bandwidth mode" detail={paused ? `Turned off until ${wakeWords(until, Date.now())}.` : 'One agent at a time and fewer GitHub checks.'}>
        <Select label="Low-bandwidth mode" value={mode} onChange={(v) => void api.session.setPrefs({ lowBandwidth: v, lowBandwidthOffUntil: null })} options={OPTIONS.map((o) => ({ ...o }))} />
      </Row>
    </Group>
  );
}
