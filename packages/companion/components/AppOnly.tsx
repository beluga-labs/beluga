import { AppWindow, Fingerprint, LayoutGrid, MonitorSmartphone, Smartphone, WifiOff } from 'lucide-react-native';
import { useState } from 'react';
import { Linking, View } from 'react-native';
import { useComputerWords } from '../lib/hooks';
import type { IconLike } from './AgentMark';
import { Sheet } from './Sheet';
import { Button, Row, T } from './ui';
import { color } from '../lib/theme';

/** Where the app is: the newest release's page. */
const APP_URL = 'https://github.com/beluga-labs/beluga/releases/latest';

/** In a browser (BLG-2004): what only the phone app does, said once here and nowhere else in the way. */
export function AppOnlyRow() {
  const w = useComputerWords();
  const [open, setOpen] = useState(false);
  const only: readonly { Icon: IconLike; label: string; sub: string }[] = [
    { Icon: MonitorSmartphone, label: `${w.Your} using this phone`, sub: 'Beluga Link, Wireless debugging and the screen mirror' },
    { Icon: LayoutGrid, label: 'Home Screen widgets', sub: 'Your dashboards’ tiles beside your other apps' },
    { Icon: AppWindow, label: 'Your other computers', sub: `Linked by themselves, also while ${w.your} sleeps` },
    { Icon: Fingerprint, label: 'Your fingerprint', sub: 'Full Beluga asks for it each time it opens' },
    { Icon: WifiOff, label: 'A direct link', sub: 'From the phone straight to the computer where the network lets it' },
  ];
  return (
    <>
      <Row Icon={Smartphone} label="Only in the app" sub={`Widgets, ${w.your} using this phone, and more`} onPress={() => setOpen(true)} />
      <Sheet visible={open} onDismiss={() => setOpen(false)} window>
        <View style={{ paddingHorizontal: 22, paddingBottom: 14, gap: 18 }}>
          <View style={{ gap: 4 }}>
            <T v="heading">Only in the app</T>
            <T v="callout">Everything else works here as it does there.</T>
          </View>
          {only.map(({ Icon, label, sub }) => (
            <View key={label} style={{ flexDirection: 'row', gap: 14, alignItems: 'flex-start' }}>
              <View style={{ paddingTop: 2 }}>
                <Icon color={color.text2} size={20} />
              </View>
              <View style={{ flex: 1, gap: 1 }}>
                <T v="body" style={{ fontWeight: '500' }}>
                  {label}
                </T>
                <T v="caption">{sub}</T>
              </View>
            </View>
          ))}
          <Button label="Get the Android app" onPress={() => void Linking.openURL(APP_URL)} />
        </View>
      </Sheet>
    </>
  );
}
