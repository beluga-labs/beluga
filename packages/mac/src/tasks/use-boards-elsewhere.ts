import { useMemo } from 'react';
import { useComputerSources } from '../factory/sidebar/use-sidebar-work.js';
import { useApp, useMachine } from '../lib/beluga.js';
import { type BoardThere, type Tagged, boardsElsewhere } from '../machines/remote-work.js';

const NONE: ReadonlyArray<Tagged<BoardThere>> = [];

/**
 * The boards of projects only your other computers have (BLG-1908). Not the factories': a factory's
 * projects are under Factories. None on another computer's own page: that shows its boards alone.
 */
export function useBoardsElsewhere(): ReadonlyArray<Tagged<BoardThere>> {
  const machine = useMachine();
  const sources = useComputerSources();
  const projects = useApp((s) => s.projects);
  return useMemo(() => (machine ? NONE : boardsElsewhere(projects.filter((p) => p.root), sources)), [machine, projects, sources]);
}
