import { router } from 'expo-router';
import type { BottomTabBarProps } from 'expo-router/build/layouts/Tabs';
import { House, Layers, MessagesSquare, Mic, Users } from 'lucide-react-native';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useAllNeeds, useView, useComputerWords } from '../lib/hooks';
import type { HomeView } from '../lib/link/protocol';
import { color } from '../lib/theme';
import { voiceAvailable } from '../lib/voice';
import { haptic, Press, T } from './ui';

/**
 * The dock: one field to ask your computer for anything (its microphone listens at once), over the
 * tabs: Home · Chats · Work · Friends. Solid, with a hairline on top; the tab you're on is in full
 * ink, the rest quiet; badges count what's waiting.
 */
const ICONS = { index: House, chats: MessagesSquare, work: Layers, friends: Users } as const;
const LABELS = { index: 'Home', chats: 'Chats', work: 'Work', friends: 'Friends' } as const;

export function TabBar({ state, navigateToTab, insets }: BottomTabBarProps) {
  const w = useComputerWords();
  const [width, setWidth] = useState(0);
  const home = useView<HomeView>('home');
  const needs = useAllNeeds(home?.data.needsYou);
  // Home: what needs you; Chats: your agents' unread chats; Friends: unread messages. Reviews are on Home.
  const badges: Record<string, number> = { index: needs.length, chats: home?.data.unread.work ?? 0, friends: home?.data.unread.chats ?? 0 };
  const slot = width / state.routes.length;
  const ask = (voice: boolean) => {
    haptic.commit();
    router.push(voice ? { pathname: '/ask', params: { voice: '1' } } : '/ask');
  };

  const tab = (route: (typeof state.routes)[number], i: number) => {
    const name = route.name as keyof typeof ICONS;
    const Icon = ICONS[name] ?? House;
    const on = state.index === i;
    const badge = badges[name] ?? 0;
    return (
      <Press key={route.key} onPress={() => !on && navigateToTab(route.key)} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={badge ? `${LABELS[name]}, ${badge}` : LABELS[name]} style={{ width: slot, height: 50, alignItems: 'center', justifyContent: 'center', gap: 3 }}>
        <View>
          <Icon color={on ? color.text : color.text3} size={22} strokeWidth={on ? 2 : 1.75} />
          {badge > 0 ? (
            <View style={{ position: 'absolute', top: -5, right: -11, minWidth: 18, height: 18, paddingHorizontal: 5, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: name === 'index' ? color.error : color.text, borderWidth: 2, borderColor: color.bar }}>
              {/* Solid in both themes: dark's tints are see-through, and a count over an icon must read at a glance. */}
              <Text style={{ color: color.bar, fontSize: 10, fontWeight: '800' }}>{badge > 9 ? '9+' : badge}</Text>
            </View>
          ) : null}
        </View>
        <Text style={{ fontSize: 11, fontWeight: on ? '600' : '500', color: on ? color.text : color.text3 }}>{LABELS[name]}</Text>
      </Press>
    );
  };

  return (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={{ position: 'absolute', left: 0, right: 0, bottom: 0, paddingBottom: Math.max(insets.bottom, 6), backgroundColor: color.bar, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: color.hairlineStrong }}>
      <View style={{ paddingHorizontal: 14, paddingTop: 10, paddingBottom: 4 }}>
        <View style={{ height: 46, borderRadius: 23, flexDirection: 'row', alignItems: 'center', backgroundColor: color.sunken }}>
          <Press haptics={false} onPress={() => ask(false)} accessibilityRole="button" accessibilityLabel={`Ask ${w.your}`} style={{ flex: 1, height: 46, justifyContent: 'center', paddingLeft: 18 }}>
            <T v="body" c={color.text2} numberOfLines={1}>
              Ask {w.your}…
            </T>
          </Press>
          {voiceAvailable() ? (
            <Press haptics={false} onPress={() => ask(true)} accessibilityRole="button" accessibilityLabel={`Say it to ${w.your}`} hitSlop={4} style={{ width: 38, height: 38, marginRight: 4, borderRadius: 19, alignItems: 'center', justifyContent: 'center', backgroundColor: color.primary }}>
              <Mic color={color.onPrimary} size={19} strokeWidth={2} />
            </Press>
          ) : null}
        </View>
      </View>
      <View style={{ height: 54, flexDirection: 'row', alignItems: 'center' }}>{state.routes.map((r, i) => tab(r, i))}</View>
    </View>
  );
}
