import { router } from 'expo-router';
import { useEffect } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { withAttachments } from '../lib/composer';
import { useComputerWords, useLink } from '../lib/hooks';
import { sends } from '../lib/sends';
import { takeShared } from '../lib/shared';
import { store } from '../lib/store';
import { color } from '../lib/theme';

/**
 * Where a share from another app lands (app/+native-intent.tsx): it takes the files and words that
 * came, then opens Ask in its place, with them attached, to pick the chat they go to.
 */
export default function Share() {
  const w = useComputerWords();
  const { ready, mode } = useLink();
  useEffect(() => {
    if (!ready) return;
    if (!mode) {
      store.toast({ text: `Pair this phone with ${w.your} first, then share again.`, tone: 'info' });
      return router.replace('/pair');
    }
    let alive = true;
    takeShared().then(
      ({ text, files, missed }) => {
        if (!alive) return;
        const { list, left } = withAttachments([], files);
        const said = [missed.length ? `Couldn’t read ${missed.join(', ')}.` : '', left ?? ''].filter(Boolean).join(' ');
        if (said) store.toast({ text: said, tone: 'error' });
        if (!text && !list.length) return leave();
        sends.draft = { text, files: list, shared: true };
        if (router.canGoBack()) return router.replace('/ask');
        // The share opened the app: Home goes under the sheet.
        leave();
        setTimeout(() => router.push('/ask'), 60);
      },
      (e: Error) => {
        if (!alive) return;
        store.toast({ text: e.message, tone: 'error' });
        leave();
      },
    );
    return () => {
      alive = false;
    };
  }, [ready, mode]);
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: color.bg }}>
      <ActivityIndicator color={color.text2} />
    </View>
  );
}

function leave(): void {
  if (router.canGoBack()) router.back();
  else router.replace('/(tabs)');
}
