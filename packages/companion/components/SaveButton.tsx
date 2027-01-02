import { Download } from 'lucide-react-native';
import { ActivityIndicator } from 'react-native';
import { useSaving } from '../lib/hooks';
import type { OutputView } from '../lib/link/protocol';
import { saveOutput } from '../lib/saved';
import { store } from '../lib/store';
import { color } from '../lib/theme';
import { haptic, Press, T } from './ui';

/**
 * The one Save: top right on every page that shows a file (app/viewer.tsx, app/file.tsx), with how
 * far it got in it. `o` is missing while the file is still being read (`reading`), or when it can't
 * leave the computer. `stage`: over the viewer's dark stage.
 */
export function SaveButton({ o, topic, reading, stage }: { readonly o: OutputView | undefined; readonly topic?: string; readonly reading?: boolean; readonly stage?: boolean }) {
  const saving = useSaving(o?.ref);
  const busy = saving?.status === 'loading';
  const ink = stage ? color.stage : color.onPrimary;
  const save = () => {
    haptic.tap();
    if (o) return void saveOutput(o, topic);
    const w = store.words();
    store.toast({ text: store.supports('handed') ? `This file stays on ${w.your}.` : `Update Beluga on ${w.your} to save this file here.`, tone: 'info' });
  };
  // A big file says how far it is; a small one is there before you read it.
  const label = !busy ? 'Save' : (saving.size ?? 0) > 1024 * 1024 ? `${Math.floor((saving.got / saving.size!) * 100)}%` : 'Saving…';
  return (
    <Press onPress={save} disabled={busy || reading} accessibilityLabel={busy ? `Saving, ${label}` : `Save ${o?.name ?? 'this file'} to the phone`} style={{ height: 38, minWidth: 84, paddingHorizontal: 14, borderRadius: 19, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: stage ? color.onStage : color.primary, opacity: reading ? 0.5 : 1 }}>
      {busy ? <ActivityIndicator color={ink} size="small" /> : <Download color={ink} size={16} />}
      <T v="callout" c={ink} style={{ fontWeight: '700', fontVariant: ['tabular-nums'] }}>
        {label}
      </T>
    </Press>
  );
}
