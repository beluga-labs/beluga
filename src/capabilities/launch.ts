import path from 'node:path';
import os from 'node:os';
import { placeOf } from '../core/claude-code/watch.js';
import { belugaHome } from '../core/home.js';
import type { Store } from '../core/store.js';
import { knownServers } from './adapters/known-servers.js';
import { UseFile } from './adapters/use-file.js';
import type { RunUses } from './ports/run-uses.js';
import { CapabilityRecorder } from './recorder.js';

/** Which capabilities your agents use, kept on this computer by the daemon. */
const recorders = new WeakMap<object, RunUses>();

/** The recorder of this session; none where no daemon runs it (tests, a plain terminal session). */
export const capabilityUsesOf = (session: object): RunUses | undefined => recorders.get(session);

export const capabilityUsesPath = (): string => path.join(belugaHome(), 'capability-uses.jsonl');

/** Start recording for the daemon. The demo keeps its uses in memory and reads none of your settings. */
export function launchCapabilities(host: { readonly session: object; readonly store: Store; readonly demo: boolean }): () => void {
  const log = new UseFile({ file: host.demo ? null : capabilityUsesPath() });
  const claudeJson = process.env.CLAUDE_CONFIG_DIR ? path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json') : path.join(os.homedir(), '.claude.json');
  const servers = host.demo ? () => [] : knownServers({ claudeJson, codexHome: process.env.CODEX_HOME || path.join(os.homedir(), '.codex') });
  const projectOf = (cwd: string): string | undefined => {
    const { projects } = host.store.getState();
    const { projectId } = placeOf(projects, cwd);
    return projects.find((p) => p.id === projectId)?.root || undefined;
  };
  recorders.set(host.session, new CapabilityRecorder({ log, servers, projectOf }));
  return () => {
    recorders.delete(host.session);
    log.flush();
  };
}
