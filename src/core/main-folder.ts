import type { AgentPlace } from '../agent/types.js';
import { realOf } from './shares.js';

/**
 * Settings › Agent › Chats in a main folder, at Work freely: a main folder's place without its
 * questions-only rule (policy.ts askOnly), for a run agent-host.ts says is yours. The folder is no
 * longer one the chat must leave before it writes (movesFor); your other projects' main folders
 * still are. A read-only thread's place (`stays`), a folder where tasks take turns (`shared`) and a run
 * updating main (`syncMain`) stay as they are.
 */
export function freeInMainFolder(place: AgentPlace): AgentPlace {
  if (!place.askOnly || place.askOnly.stays || place.askOnly.shared || place.syncMain) return place;
  const { askOnly, movesFor, ...rest } = place;
  const others = movesFor?.filter((root) => realOf(root) !== realOf(place.cwd));
  return { ...rest, mainFolder: { project: askOnly.project }, ...(others?.length ? { movesFor: others } : {}) };
}
