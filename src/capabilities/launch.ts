import path from 'node:path';
import os from 'node:os';
import { claudeHome, codexHome } from '../core/claude-code/launch.js';
import { belugaHome } from '../core/home.js';
import type { Store } from '../core/store.js';
import { isUnder } from '../shared/path-inside.js';
import type { Project } from '../workspaces/types.js';
import { knownServers } from './adapters/known-servers.js';
import { UseFile } from './adapters/use-file.js';
import { TranscriptImporter } from './importer.js';
import type { RunUses } from './ports/run-uses.js';
import { CapabilityRecorder } from './recorder.js';

/** Which capabilities your agents use, kept on this computer by the daemon. */
const recorders = new WeakMap<object, RunUses>();

/** The import waits for the app to settle after start, then looks for what's new now and then. */
const IMPORT_AFTER_MS = 10_000;
const IMPORT_EVERY_MS = 10 * 60_000;

/** The recorder of this session; none where no daemon runs it (tests, a plain terminal session). */
export const capabilityUsesOf = (session: object): RunUses | undefined => recorders.get(session);

/** Start recording for the daemon, and read your past conversations. The demo keeps its uses in memory and reads nothing of yours. */
export function launchCapabilities(host: { readonly session: object; readonly store: Store; readonly demo: boolean }): () => void {
  const log = new UseFile({ file: host.demo ? null : path.join(belugaHome(), 'capability-uses.jsonl') });
  const claudeJson = path.join(process.env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json');
  const servers = host.demo ? () => [] : knownServers({ claudeJson, codexHome: codexHome() });
  const projectOf = (cwd: string): string | undefined => projectFolderOf(host.store.getState().projects, cwd);
  recorders.set(host.session, new CapabilityRecorder({ log, servers, projectOf }));
  const importer = host.demo ? undefined : new TranscriptImporter({ log, claudeHome: claudeHome(), codexHome: codexHome(), stateFile: path.join(belugaHome(), 'capability-import.json'), servers, projectOf });
  const timers = importer ? [setTimeout(() => void importer.run(), IMPORT_AFTER_MS), setInterval(() => void importer.run(), IMPORT_EVERY_MS)] : [];
  for (const t of timers) t.unref();
  return () => {
    for (const t of timers) clearTimeout(t);
    importer?.stop();
    recorders.delete(host.session);
    log.flush();
  };
}

/** The folder of the project a folder is in, or is a worktree of (an archived one's too: its past calls were that project's). */
export function projectFolderOf(projects: readonly Project[], cwd: string): string | undefined {
  return (projects.find((p) => p.workspaces.some((w) => isUnder(w.path, cwd))) ?? projects.find((p) => isUnder(p.root, cwd)))?.root || undefined;
}
