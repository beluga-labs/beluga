import { Check, Clock, X } from 'lucide-react-native';
import { useState } from 'react';
import { View } from 'react-native';
import { ago } from '../lib/hooks';
import { calls } from '../lib/link/calls';
import type { Call } from '../lib/link/calls';
import type { EndView } from '../lib/link/protocol';
import { store } from '../lib/store';
import { color } from '../lib/theme';
import { Options } from './Options';
import { Button, Card, Hairline, haptic, More, T } from './ui';

/** Tomorrow, or in so many days, at nine. */
const morning = (days: number): number => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, 9).getTime();
};

/** 1.89: what a whale found and nobody settled yet, each with its own buttons, as on the computer. */
export function Ends({ ends, bare }: { readonly ends: readonly EndView[]; /** Under a message that says it already: only what to tap. */ readonly bare?: boolean }) {
  if (!ends.length) return null;
  const rows = ends.map((e, i) => <End key={e.id} e={e} bare={bare} first={i === 0} />);
  return bare ? <View style={{ gap: 12, paddingTop: 6 }}>{rows}</View> : <Card style={{ paddingVertical: 4 }}>{rows}</Card>;
}

function End({ e, bare, first }: { readonly e: EndView; readonly bare?: boolean | undefined; readonly first: boolean }) {
  const [menu, setMenu] = useState(false);
  const [busy, setBusy] = useState(false);
  const call = (c: Call, said?: string): void => {
    haptic.commit();
    setBusy(true);
    void store
      .call(c, { queue: false })
      .then(
        () => said && store.toast({ text: said, tone: 'ok' }),
        (err: Error) => store.toast({ text: err.message, tone: 'error' }),
      )
      .finally(() => setBusy(false));
  };
  const stands = e.state === 'closed' ? 'Settled' : e.state === 'working' ? `${e.picked ?? 'Work'}: at it now` : e.state === 'open' ? 'It keeps an eye on it' : undefined;
  return (
    <View>
      {first || bare ? null : <Hairline />}
      <View style={bare ? { gap: 8 } : { padding: 14, gap: 8 }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
          <View style={{ flex: 1, gap: 3 }}>
            <T v={bare ? 'callout' : 'body'} c={color.text} style={{ fontWeight: '600' }}>
              {e.title}
            </T>
            {bare ? null : <T v="callout">{e.why}</T>}
            <T v="caption" c={color.text3}>
              {[stands, bare ? undefined : e.project, bare ? undefined : ago(e.at)].filter(Boolean).join(' · ')}
            </T>
          </View>
          {e.state === 'closed' ? null : <More onPress={() => setMenu(true)} label={`More for ${e.title}`} />}
        </View>
        {e.state === 'waiting' ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {e.options.map((o, i) => (
              <Button key={o.label} label={o.label} quiet={i > 0 || !first} disabled={busy} onPress={() => call(calls.endTap(e.id, o.label))} style={{ height: 40, paddingHorizontal: 14 }} />
            ))}
          </View>
        ) : null}
      </View>
      <Options
        visible={menu}
        onClose={() => setMenu(false)}
        title={e.title}
        options={[
          { label: 'Done', Icon: Check, onPress: () => call(calls.endSettle(e.id, 'done'), 'Settled') },
          { label: 'Remind Me Tomorrow', Icon: Clock, onPress: () => call(calls.endLater(e.id, morning(1)), 'Tomorrow at nine') },
          { label: 'Remind Me Next Week', Icon: Clock, onPress: () => call(calls.endLater(e.id, morning(7)), 'In a week') },
          { label: 'Not Important', Icon: X, onPress: () => call(calls.endSettle(e.id, 'ignored'), 'Left alone') },
        ]}
      />
    </View>
  );
}
