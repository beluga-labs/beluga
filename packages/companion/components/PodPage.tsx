import { useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { View } from 'react-native';
import { useAllNeeds, useSupports, useView } from '../lib/hooks';
import { kv } from '../lib/kv';
import type { HomeView, SentinelsView } from '../lib/link/protocol';
import { AskEveryone, DashboardChips, NumbersHome } from './Dashboard';
import { Ends } from './Ends';
import { NeedsStack } from './Needs';
import { SENTINEL_SEEN, SentinelsList } from './Sentinels';
import { T } from './ui';

/**
 * Your pod (BLG-237, BLG-1829), in Work › Pod: who needs you with the answers to tap, the first
 * dashboard's numbers, everyone at once in one chat, and then each whale with what it found.
 */
export function PodPage() {
  const on = useSupports('sentinel');
  const pod = useView<SentinelsView>(on ? 'sentinels' : undefined)?.data.sentinels ?? [];
  const needs = useAllNeeds(useView<HomeView>('home')?.data.needsYou).filter((n) => n.topic?.startsWith('sentinel:') || n.topic?.startsWith('conv:sentinel-chat:'));
  // Those that wait for you first; one that is worked on needs nothing.
  const open = pod.flatMap((s) => s.ends ?? []).filter((e) => e.state === 'waiting' && !needs.some((n) => n.id === `sentinel-end:${e.id}`));
  useFocusEffect(
    useCallback(() => {
      kv.set(SENTINEL_SEEN, Date.now());
    }, []),
  );
  return (
    <View style={{ gap: 20 }}>
      <NumbersHome />
      <DashboardChips />
      {needs.length ? (
        <View style={{ gap: 10 }}>
          <T v="heading" style={{ paddingHorizontal: 20 }}>
            Needs you
          </T>
          <NeedsStack items={needs} />
        </View>
      ) : null}
      {open.length ? (
        <View style={{ gap: 10, paddingHorizontal: 16 }}>
          <T v="heading">Loose ends</T>
          <Ends ends={open.slice(0, 5)} />
        </View>
      ) : null}
      <AskEveryone />
      <SentinelsList />
    </View>
  );
}
