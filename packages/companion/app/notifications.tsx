import { useState } from 'react';
import { Platform, ScrollView, Switch, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { DND_CHOICES, dndFor, dndLabel } from '../../../src/shared/quiet';
import { turnStayOn } from '../components/HomeRows';
import { Options } from '../components/Options';
import { REACH, useReach } from '../components/Reach';
import { Header, Screen, useScrolled } from '../components/Screen';
import { Button, Card, haptic, Row, StatusDot, T } from '../components/ui';
import { InstallSheet } from '../components/WebApp';
import { webApp } from '../../../src/shared/web-app';
import { MoonStar } from 'lucide-react-native';
import { useComputerWords, useLink } from '../lib/hooks';
import { type NoticeKey, type NotifyPrefs, quietNow } from '../lib/notice-rules';
import { permission, prefs, setPrefs } from '../lib/notifications';
import { askBatteryUnrestricted, setStay, stayAvailable, stayOn } from '../lib/stay';
import { store } from '../lib/store';
import { color, ink } from '../lib/theme';

const KINDS: readonly { readonly key: NoticeKey; readonly label: string; readonly sub: string }[] = [
  { key: 'needsYou', label: 'Needs you', sub: 'A question, an approval, a request' },
  { key: 'done', label: 'Finished', sub: 'An agent is done' },
  { key: 'problems', label: 'Problems', sub: 'Something failed or stopped' },
  { key: 'mentions', label: 'Messages', sub: 'A friend writes to you' },
  { key: 'pod', label: 'Pod', sub: 'A whale has news' },
];

/** Settings › Notifications: do they reach this phone (and the one thing that fixes it), what about, and quiet for a while. */
export default function NotificationSettings() {
  const w = useComputerWords();
  const link = useLink();
  const { scrolled, onScroll } = useScrolled();
  const insets = useSafeAreaInsets();
  const { reach, again } = useReach();
  const [p, setP] = useState<NotifyPrefs>(prefs());
  const [stay, setStayOn] = useState(stayOn());
  const [quieting, setQuieting] = useState(false);
  const [installing, setInstalling] = useState(false);
  const canStay = link.mode === 'bare' && stayAvailable();
  const save = (next: NotifyPrefs) => {
    haptic.tap();
    setP(next);
    setPrefs(next);
    again();
  };
  const toggleStay = () => {
    haptic.tap();
    if (stay) {
      setStay(false);
      store.staySet();
    } else turnStayOn();
    setStayOn(!stay);
    again();
  };
  const toggle = (on: boolean) => (
    <View pointerEvents="none">
      <Switch value={on} trackColor={{ true: ink.mint, false: color.hairlineStrong }} thumbColor={color.white} {...(Platform.OS === 'web' ? ({ activeThumbColor: color.white } as object) : {})} />
    </View>
  );
  const quiet = quietNow(p, Date.now());
  const r = reach ? REACH[reach] : undefined;
  const fix = reach === 'blocked' ? { label: 'Turn on', run: () => void permission(true).then(again) } : reach === 'open-only' && canStay ? { label: 'Stay connected', run: toggleStay } : reach === 'browser-off' ? { label: 'Turn on', run: () => void webApp()?.pushOn(p).catch((e: Error) => store.toast({ text: e.message, tone: 'error' })).then(again) } : reach === 'browser-install' ? { label: 'Show me how', run: () => setInstalling(true) } : reach === 'battery' ? { label: 'Allow in background', run: askBatteryUnrestricted } : undefined;
  return (
    <Screen>
      <Header scrolled={scrolled} back title="Notifications" />
      <ScrollView onScroll={onScroll} scrollEventThrottle={32} contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 40, gap: 22 }}>
        {r ? (
          <Card style={{ padding: 18, gap: 14 }}>
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <View style={{ paddingTop: 7 }}>
                <StatusDot c={r.tone === 'ok' ? color.ok : r.tone === 'warn' ? color.warn : color.text3} size={9} />
              </View>
              <View style={{ flex: 1, gap: 3 }}>
                <T v="heading">{r.title}</T>
                <T v="callout">{r.line(w.your)}</T>
              </View>
            </View>
            {fix ? <Button label={fix.label} onPress={fix.run} /> : null}
          </Card>
        ) : null}

        <Card>
          {canStay ? <Row first label="Stay connected" sub="Works with the app closed. Uses more battery" right={toggle(stay)} onPress={toggleStay} chevron={false} /> : null}
          {webApp() && (reach === 'yes' || reach === 'quiet') ? <Row first label="On in this browser" sub="Also with Beluga closed" right={toggle(true)} onPress={() => void webApp()?.pushOff().catch((e: Error) => store.toast({ text: e.message, tone: 'error' })).then(again)} chevron={false} /> : null}
          <Row first={!canStay && !(webApp() && (reach === 'yes' || reach === 'quiet'))} label="Do Not Disturb" sub={quiet ? `On ${dndLabel({ dnd: p.dnd ?? null })}` : 'Off'} right={toggle(quiet)} onPress={() => (quiet ? save({ ...p, dnd: null }) : setQuieting(true))} chevron={false} />
        </Card>

        <View style={{ gap: 8 }}>
          <T v="eyebrow" style={{ paddingHorizontal: 6 }}>
            Tell me about
          </T>
          <Card>
            {KINDS.map((k, i) => (
              <Row key={k.key} first={i === 0} label={k.label} sub={k.sub} right={toggle(p[k.key])} onPress={() => save({ ...p, [k.key]: !p[k.key] })} chevron={false} />
            ))}
          </Card>
          <T v="caption" style={{ paddingHorizontal: 6 }}>
            Only on this phone. The list behind the bell keeps everything.
          </T>
        </View>
      </ScrollView>
      <InstallSheet visible={installing} onClose={() => setInstalling(false)} />
      <Options visible={quieting} onClose={() => setQuieting(false)} title="Do Not Disturb" options={DND_CHOICES.map((c) => ({ Icon: MoonStar, label: c.label, onPress: () => save({ ...p, dnd: dndFor(c.value) }) }))} />
    </Screen>
  );
}
