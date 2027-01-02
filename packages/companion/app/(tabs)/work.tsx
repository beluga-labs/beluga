import { useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FactoryList, useFactories } from '../../components/Factory';
import { PlansList } from '../../components/Plans';
import { PluginPages } from '../../components/PluginPages';
import { PodPage } from '../../components/PodPage';
import { Header, Screen, useScrolled } from '../../components/Screen';
import { Segments } from '../../components/Segments';
import { TasksList } from '../../components/Tasks';
import { useSupports, useView } from '../../lib/hooks';
import type { HomeView, PlansView, TasksView } from '../../lib/link/protocol';
import { TAB_BAR_H } from '../../lib/theme';

/** Work: your tasks, your plans, your pod with its numbers, and the factory you're in (BLG-1543), only when you're in one. */
export default function Work() {
  const { scrolled, onScroll } = useScrolled();
  const insets = useSafeAreaInsets();
  const plans = useView<PlansView>('plans');
  const tasksOn = useSupports('tasks');
  const tasks = useView<TasksView>(tasksOn ? 'tasks' : undefined);
  const { tab: wanted } = useLocalSearchParams<{ tab?: string }>();
  const factories = useFactories();
  const [picked, setTab] = useState<'plans' | 'tasks' | 'pod' | 'plugins' | 'factory'>(wanted === 'plans' || wanted === 'plugins' || wanted === 'factory' || wanted === 'pod' ? wanted : tasksOn ? 'tasks' : 'plans');
  const podOn = useSupports('sentinel');
  // What your plugins have to open, in Full Beluga: only where this phone may open it.
  const pages = useView<HomeView>('home')?.data.plugins ?? [];
  // Out of every factory now, or a computer without a pod or a plugin: back to Plans.
  const tab = (picked === 'factory' && !factories.length) || (picked === 'plugins' && !pages.length) || (picked === 'pod' && !podOn) ? 'plans' : picked;
  const waitsForYou = factories.reduce((n, f) => n + f.queue.filter((q) => q.mine && q.state === 'waiting').length, 0);
  const runningPlans = plans?.data.plans.filter((p) => p.state === 'running').length ?? 0;
  const inReview = tasks?.data.projects.reduce((n, p) => n + (p.groups.find((g) => g.status === 'in_review')?.tasks.length ?? 0), 0) ?? 0;

  return (
    <Screen>
      <Header scrolled={scrolled} title="Work" at={(tab === 'tasks' ? tasks : plans)?.at} />
      {tasksOn || podOn || pages.length || factories.length ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
          <Segments
            value={tab}
            onChange={setTab}
            options={[
              ...(tasksOn ? [{ key: 'tasks' as const, label: 'Tasks', badge: inReview }] : []),
              { key: 'plans', label: 'Plans', badge: runningPlans },
              ...(podOn ? [{ key: 'pod' as const, label: 'Pod' }] : []),
              ...(pages.length ? [{ key: 'plugins' as const, label: 'Plugins' }] : []),
              ...(factories.length ? [{ key: 'factory' as const, label: factories.length === 1 ? factories[0]!.name : 'Factories', badge: waitsForYou }] : []),
            ]}
          />
        </View>
      ) : null}
      <ScrollView onScroll={onScroll} scrollEventThrottle={32} contentContainerStyle={{ paddingTop: 8, paddingBottom: TAB_BAR_H + insets.bottom + 40 }} showsVerticalScrollIndicator={false}>
        <Animated.View key={tab} entering={FadeIn.duration(160)}>
          {tab === 'tasks' ? <TasksList /> : tab === 'factory' ? <FactoryList /> : tab === 'pod' ? <PodPage /> : tab === 'plugins' ? <PluginPages pages={pages} /> : <PlansList />}
        </Animated.View>
      </ScrollView>
    </Screen>
  );
}
