import { useMemo } from 'react';
import type { FactoryView } from '@beluga/shared/factory.js';
import { useApp } from '../../lib/beluga.js';
import { computerTitle } from '../../lib/os-words.js';
import type { RemoteSource, Tagged } from '../../machines/remote-work.js';
import { useRemoteSources } from '../../machines/use-remote.js';
import { useFactories } from '../join/factories.js';
import { youIn } from '../page/page-model.js';
import { usePlaceFilter } from './place-filter.js';
import { type FactoryMark, HERE, ME, type Named, type PlaceFilter, factoryListItems, factorySource, peopleOf, placeShows } from './sidebar-model.js';

/**
 * Every computer's and factory's work for the sidebar (BLG-1587): a factory's chats and worktrees as
 * its computer's rows, each with its marks, and only the rows the place filter shows. The sidebar's
 * remote rows (machines/RemoteRows.tsx) read this instead of the raw sources.
 */
export interface SidebarWork {
  /** The sources with only the rows that show. */
  readonly sources: readonly RemoteSource[];
  /** A factory row's marks, by "computer id/workspace id". */
  readonly marks: ReadonlyMap<string, FactoryMark>;
  /** The places the filter can pick, This Mac first. */
  readonly places: readonly Named[];
  /** The people the filter can pick, you first. */
  readonly people: readonly Named[];
  readonly factories: readonly FactoryView[];
  readonly filter: PlaceFilter;
}

/** The factory a computer is (its id starts with the computer's), if it is one. */
export const factoryOn = (factories: readonly Pick<FactoryView, 'id'>[], machine: string): number => factories.findIndex((f) => f.id.startsWith(machine));

export function useSidebarWork(): SidebarWork {
  const raw = useRemoteSources();
  const factories = useFactories();
  const self = useApp((st) => st.network.self?.peerId);
  const filter = usePlaceFilter();
  return useMemo(() => {
    const marks = new Map<string, FactoryMark>();
    const sources = raw.map((src) => {
      const at = factoryOn(factories, src.machine.id);
      const factory = factories[at];
      const turned = factory ? factorySource(src, factory, youIn(factory, self)) : undefined;
      const source = turned?.source ?? src;
      const place = factory?.id ?? src.machine.id;
      for (const [id, m] of turned?.marks ?? []) marks.set(`${src.machine.id}/${id}`, m);
      if (!source.snapshot) return source;
      const projects = source.snapshot.projects.flatMap((p) => {
        const work = p.workspaces.filter((w) => w.kind !== 'main');
        const kept = p.workspaces.filter((w) => w.kind === 'main' || placeShows(filter, { place, person: turned?.marks.get(w.id)?.person ?? ME }));
        // A project whose rows all went goes too; one with none to begin with stays as it was.
        if (work.length && kept.every((w) => w.kind === 'main')) return [];
        if (!work.length && !placeShows(filter, { place, person: ME })) return [];
        return [{ ...p, workspaces: kept }];
      });
      return { ...source, snapshot: { ...source.snapshot, projects } };
    });
    const places: Named[] = [
      { id: HERE, label: `This ${computerTitle()}` },
      ...raw.filter((s) => factoryOn(factories, s.machine.id) < 0).map((s) => ({ id: s.machine.id, label: s.machine.name })),
      ...factories.map((f) => ({ id: f.id, label: f.name })),
    ];
    return { sources, marks, places, people: peopleOf(factories, (f) => youIn(f, self)), factories, filter };
  }, [raw, factories, self, filter]);
}

/** Your computers' sources without the factories (Work and Sentinel list a factory's own items instead). */
export function useComputerSources(): readonly RemoteSource[] {
  const raw = useRemoteSources();
  const factories = useFactories();
  return useMemo(() => raw.filter((s) => factoryOn(factories, s.machine.id) < 0), [raw, factories]);
}

/**
 * A factory's plans or sentinels for Work and Sentinel (BLG-1587), as a computer's rows (opened on the
 * factory's computer) with the same marks as the sidebar, and only those the place filter shows.
 */
export function useFactoryList(kind: 'plan' | 'sentinel'): Array<Tagged<{ readonly id: string; readonly title: string; readonly project?: string; readonly mark: FactoryMark }>> {
  const raw = useRemoteSources();
  const factories = useFactories();
  const self = useApp((st) => st.network.self?.peerId);
  const filter = usePlaceFilter();
  return useMemo(
    () =>
      raw.flatMap((src) => {
        const factory = factories[factoryOn(factories, src.machine.id)];
        if (!factory) return [];
        const offline = !src.live || src.machine.status !== 'online';
        return factoryListItems(factory, kind, youIn(factory, self))
          .filter((x) => placeShows(filter, x.mark))
          .map((item) => ({ machine: src.machine, item, offline, ...(src.at !== undefined ? { at: src.at } : {}) }));
      }),
    [raw, factories, self, filter, kind],
  );
}
