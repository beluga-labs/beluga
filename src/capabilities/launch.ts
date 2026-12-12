import { realpathSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { claudeHome, codexHome } from '../core/claude-code/launch.js';
import { belugaHome } from '../core/home.js';
import type { Session } from '../core/session.js';
import type { Store } from '../core/store.js';
import type { CapabilityReport, ReportDays } from '../shared/capabilities.js';
import { isUnder } from '../shared/path-inside.js';
import type { Project } from '../workspaces/types.js';
import { claudeKeepsDays } from './adapters/claude-keeps.js';
import { codexConfigAt, codexLoading } from './adapters/codex-loading.js';
import { knownServers } from './adapters/known-servers.js';
import { LoadFile } from './adapters/load-file.js';
import { type CodexPlaces, codexSkills, codexSkillsOnDisk } from './adapters/codex-skill-files.js';
import { claudeSkills } from './adapters/skill-files.js';
import { UseFile } from './adapters/use-file.js';
import { DEMO_DAYS, demoSkills, demoUses } from './demo.js';
import type { ServerSetup, SkillSetup } from './domain/setup.js';
import { SkillBook } from './domain/skill-book.js';
import { TranscriptImporter } from './importer.js';
import type { RunUses } from './ports/run-uses.js';
import { CapabilityRecorder } from './recorder.js';
import { CapabilityReporter } from './reporter.js';

/** Which capabilities your agents use, kept and reported on this computer by the daemon. */

interface Capabilities {
  readonly recorder: RunUses;
  readonly report: (days: ReportDays, fresh?: boolean) => CapabilityReport;
}
const running = new WeakMap<object, Capabilities>();

/** The import waits for the app to settle after start, then looks for what's new now and then. */
const IMPORT_AFTER_MS = 10_000;
const IMPORT_EVERY_MS = 10 * 60_000;

/** The recorder of this session; none where no daemon runs it (tests, a plain terminal session). */
export const capabilityUsesOf = (session: object): RunUses | undefined => running.get(session)?.recorder;

export function capabilityReportOf(session: object, days: ReportDays, fresh?: boolean): CapabilityReport {
  const here = running.get(session);
  if (!here) throw new Error('The report on your tools and skills lives in the Beluga desktop app (its daemon).');
  return here.report(days, fresh);
}

interface Host {
  readonly session: Pick<Session, 'backend'>;
  readonly store: Store;
  readonly demo: boolean;
}

/** Start recording for the daemon, and read your past conversations. The demo keeps made-up uses in memory and reads nothing of yours. */
export function launchCapabilities(host: Host): () => void {
  const projects = (): readonly Project[] => host.store.getState().projects;
  const serversOf = (runtime: string) => async (): Promise<readonly ServerSetup[]> => (await host.session.backend?.mcpSetups?.(projects().map((p) => p.root), runtime)) ?? [];
  return host.demo ? launchDemo(host, serversOf) : launchYours(host, projects, serversOf);
}

type ServersOf = (runtime: string) => () => Promise<readonly ServerSetup[]>;

function launchYours(host: Host, projects: () => readonly Project[], serversOf: ServersOf): () => void {
  const kept = (name: string): string => path.join(belugaHome(), name);
  const log = new UseFile({ file: kept('capability-uses.jsonl') });
  const loads = new LoadFile(kept('capability-loads.json'));
  const claudeJson = path.join(process.env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json');
  const servers = knownServers({ claudeJson, codexHome: codexHome() });
  const projectOf = (cwd: string): string | undefined => projectFolderOf(projects(), cwd);
  const you = (): readonly string[] => {
    const { self, network } = host.store.getState();
    return [self?.name, network.self?.name].filter((n): n is string => Boolean(n));
  };
  const folders = (): Array<{ name: string; root: string }> => projects().filter((p) => p.root).map((p) => ({ name: p.name, root: p.root }));
  const places = (): CodexPlaces => ({ codexHome: codexHome(), userHome: os.homedir(), projects: folders(), adminDir: '/etc/codex/skills' });
  const skills = new SkillBook({ realOf, projectOf, scan: () => codexSkillsOnDisk(places()) });
  // Known before the first run: the live record names a skill by its file.
  void skills.refresh();
  const importer = new TranscriptImporter({ log, loads, skills, claudeHome: claudeHome(), codexHome: codexHome(), stateFile: kept('capability-import.json'), servers, projectOf, you, claudeKeepsDays: () => claudeKeepsDays(claudeHome()) });
  const listCodex = (): Promise<readonly SkillSetup[]> => {
    const listed = host.session.backend?.skillSetups?.(folders().map((p) => p.root), 'codex');
    return listed ?? Promise.reject(new Error('Codex isn’t running here.'));
  };
  const reporter = new CapabilityReporter({
    log,
    loads,
    importing: () => importer.importing,
    coversFrom: (runtime) => importer.coversFrom(runtime),
    agents: [
      { runtime: 'claude', loading: () => 'names', servers: serversOf('claude'), skills: () => claudeSkills(claudeHome(), projects().filter((p) => p.root)) },
      { runtime: 'codex', loading: () => codexLoading(codexHome()), servers: serversOf('codex'), skills: async () => {
          const found = await codexSkills(listCodex, places());
          skills.add(found);
          return found;
        }, settledAt: () => codexConfigAt(codexHome()) },
    ],
  });
  running.set(host.session, {
    recorder: new CapabilityRecorder({ log, servers, skills, projectOf }),
    report: (days, fresh) => {
      // Opened before the first import began: it begins now.
      if (importer.importing) void importer.run();
      return reporter.report(days, fresh);
    },
  });
  const timers = [setTimeout(() => void importer.run(), IMPORT_AFTER_MS), setInterval(() => void importer.run(), IMPORT_EVERY_MS)];
  for (const t of timers) t.unref();
  return () => {
    for (const t of timers) clearTimeout(t);
    importer.stop();
    running.delete(host.session);
    log.flush();
    loads.flush();
  };
}

function launchDemo(host: Host, serversOf: ServersOf): () => void {
  const log = new UseFile({ file: null });
  const loads = new LoadFile(null);
  const since = Date.now() - DEMO_DAYS * 86_400_000;
  demoUses(log, loads, Date.now());
  const reporter = new CapabilityReporter({
    log,
    loads,
    coversFrom: () => since,
    agents: [
      { runtime: 'claude', loading: () => 'names', servers: serversOf('claude'), skills: async () => demoSkills('claude', Date.now()) },
      { runtime: 'codex', loading: () => 'schemas', servers: serversOf('codex'), skills: async () => demoSkills('codex', Date.now()) },
    ],
  });
  running.set(host.session, { recorder: new CapabilityRecorder({ log, servers: () => [], skills: { nameOf: () => undefined }, projectOf: () => undefined }), report: (days, fresh) => reporter.report(days, fresh) });
  return () => void running.delete(host.session);
}

function realOf(file: string): string | undefined {
  try {
    return realpathSync(file);
  } catch {
    return undefined;
  }
}

/** The folder of the project a folder is in, or is a worktree of (an archived one's too: its past calls were that project's). */
export function projectFolderOf(projects: readonly Project[], cwd: string): string | undefined {
  return (projects.find((p) => p.workspaces.some((w) => isUnder(w.path, cwd))) ?? projects.find((p) => isUnder(p.root, cwd)))?.root || undefined;
}
