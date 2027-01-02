import { router } from 'expo-router';
import { BatteryWarning, BellOff, BellRing, ChevronRight, MoonStar, RefreshCw } from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import { AppState, Platform, View } from 'react-native';
import { useComputerWords, useLink } from '../lib/hooks';
import { quietNow, type Reach, reachInBrowser, reachNow } from '../lib/notice-rules';
import { permission, prefs } from '../lib/notifications';
import { askBatteryUnrestricted, batteryUnrestricted, stayAvailable, stayOn } from '../lib/stay';
import { color } from '../lib/theme';
import { webApp } from '../../../src/shared/web-app';
import type { IconLike } from './AgentMark';
import { Card, Press, T } from './ui';

/** Whether notifications reach this phone now, read again when you come back from Android's settings. `again` after a change here. */
export function useReach(): { readonly reach: Reach | undefined; readonly again: () => void } {
  const link = useLink();
  const [perm, setPerm] = useState<string>();
  const [, redraw] = useState(0);
  const again = useCallback(() => {
    redraw((n) => n + 1);
    void permission(false).then(setPerm);
  }, []);
  useEffect(() => {
    again();
    const sub = AppState.addEventListener('change', (s) => s === 'active' && again());
    return () => sub.remove();
  }, []);
  const demo = link.mode !== 'bare';
  if (perm === undefined) return { reach: undefined, again };
  if (webApp()) return { reach: reachInBrowser(perm, quietNow(prefs(), Date.now())), again };
  return { reach: reachNow({ permission: perm, canStay: stayAvailable() && !demo, stay: stayOn(), unrestricted: batteryUnrestricted(), linked: link.phase === 'open', quiet: quietNow(prefs(), Date.now()) }), again };
}

export const REACH: Record<Reach, { readonly Icon: IconLike; readonly title: string; readonly line: (your: string) => string; readonly tone: 'ok' | 'warn' | 'plain' }> = {
  yes: { Icon: BellRing, title: 'Notifications reach this phone', line: (your) => `While you use ${your}, this phone stays quiet.`, tone: 'ok' },
  reconnecting: { Icon: RefreshCw, title: 'Reconnecting', line: (your) => `${your[0]!.toUpperCase()}${your.slice(1)} is away. What you miss comes when it’s back.`, tone: 'plain' },
  quiet: { Icon: MoonStar, title: 'Do Not Disturb is on', line: () => 'Notifications wait in the list, without a sound.', tone: 'plain' },
  blocked: { Icon: BellOff, title: `Off in ${Platform.OS === 'ios' ? 'iPhone' : 'Android'} settings`, line: () => 'This phone blocks notifications from Beluga.', tone: 'warn' },
  'open-only': { Icon: BellOff, title: 'Only while Beluga is open', line: () => 'With the app closed, nothing reaches this phone.', tone: 'warn' },
  'browser-off': { Icon: BellOff, title: 'Notifications are off', line: () => 'Turned on, they reach this phone with Beluga closed too.', tone: 'plain' },
  'browser-blocked': { Icon: BellOff, title: 'This browser blocks them', line: () => 'Allow notifications for this page in the browser’s settings.', tone: 'warn' },
  'browser-install': { Icon: BellOff, title: 'Add Beluga to your Home Screen first', line: () => 'An iPhone sends notifications only to an app there.', tone: 'plain' },
  battery: { Icon: BatteryWarning, title: 'They may stop at night', line: () => 'Android’s battery saver can cut the link.', tone: 'warn' },
};

/** The inbox says so only when something is wrong; a tap goes to where it's fixed. */
export function ReachRow() {
  const w = useComputerWords();
  const { reach } = useReach();
  if (!reach || REACH[reach].tone !== 'warn') return null;
  const r = REACH[reach];
  return (
    <Press onPress={() => (reach === 'battery' ? askBatteryUnrestricted() : reach === 'blocked' ? void permission(true) : router.push('/notifications'))} style={{ marginHorizontal: 16 }}>
      <Card style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14 }}>
        <r.Icon color={color.warn} size={20} />
        <View style={{ flex: 1 }}>
          <T v="body" style={{ fontWeight: '500' }}>
            {r.title}
          </T>
          <T v="caption">{r.line(w.your)}</T>
        </View>
        <ChevronRight color={color.text3} size={18} />
      </Card>
    </Press>
  );
}
