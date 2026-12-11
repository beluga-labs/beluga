import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { claudeHome, codexHome } from '../core/claude-code/launch.js';
import { belugaHome } from '../core/home.js';
import type { Session } from '../core/session.js';
import type { Store } from '../core/store.js';
import type { CapabilityReport, ConnectionRow, ReportDays } from '../shared/capabilities.js';
import type { SearchSwitchView } from '../shared/capability-switch.js';
import type { ComparedMethod, ComparisonView } from '../shared/capability-compare.js';
import { isUnder } from '../shared/path-inside.js';
import type { Project } from '../workspaces/types.js';
import { claudeKeepsDays } from './adapters/claude-keeps.js';
import { claudeServers } from './adapters/claude-servers.js';
import { hasMoreServers, mcpHooks } from './adapters/claude-settings.js';
import { fold } from './domain/capability.js';
import { codexConfigAt, codexLoading } from './adapters/codex-loading.js';
import { connectorLinks } from './adapters/connector-link.js';
import { knownServers } from './adapters/known-servers.js';
import { LoadFile } from './adapters/load-file.js';
import { type CodexPlaces, codexSkills, codexSkillsOnDisk } from './adapters/codex-skill-files.js';
import { mcpLinks } from './adapters/mcp-link.js';
import { ownerSources } from './adapters/owner-sources.js';
import { SIGN_IN_FILE, SignInFile } from './adapters/sign-in-file.js';
import { claudeSkills, type SkillLimits } from './adapters/skill-files.js';
import { leftOut, skillLimits } from './adapters/skill-limits.js';
import { UseFile } from './adapters/use-file.js';
import { ASK_FILE, AskFile } from './adapters/ask-file.js';
import { belugaSuites } from './adapters/beluga-suites.js';
import { PastAsks } from './adapters/past-asks.js';
import type { CatalogSources, RunCatalog } from './catalog.js';
import { type ComparedCatalog, SilentComparison } from './comparison.js';
import { DEMO_DAYS, demoSkills, demoUses } from './demo.js';
import { demoComparison } from './demo-comparison.js';
import { DEMO_SERVERS, demoLinks } from './demo-connections.js';
import { addonFor, removeSemantic, semanticDir } from '../external/adapters/semantic-fetch.js';
import { openIndex, semanticFeature, type SemanticFeature, type SemanticIndex } from '../external/adapters/semantic-search.js';
import { decisionModelView, pickedDecisionModel } from './decision.js';
import { wordsCleaner } from './domain/clean-words.js';
import type { ServerSetup, SkillSetup } from './domain/setup.js';
import { SkillBook } from './domain/skill-book.js';
import { TranscriptImporter } from './importer.js';
import { OwnConnections } from './own-connections.js';
import type { DecisionModel } from './ports/decision-model.js';
import type { RunUses } from './ports/run-uses.js';
import type { OpenLink } from './ports/server-link.js';
import { CapabilityRanker, type RankMethod } from './ranker.js';
import { CapabilityRecorder } from './recorder.js';
import { CapabilityReporter } from './reporter.js';
import { SWITCH_FILE, SwitchFile } from './adapters/switch-file.js';
import { ADAPTIVE } from './domain/compare.js';
import { AgentSearch, type RunSearch } from './searching.js';
import { CapabilitySwitch } from './switch.js';
import { Switching } from './switching.js';
import { SignIns } from './sign-ins.js';
import { experimentOn, ranksByMeaning } from '../shared/experiments.js';

/** Which capabilities your agents use, kept and reported on this computer by the daemon, and Beluga's own connections to your servers. */

interface Capabilities {
  readonly recorder: RunUses;
  readonly report: (days: ReportDays, fresh?: boolean) => CapabilityReport;
  readonly own: OwnConnections;
  readonly comparison: SilentComparison;
  readonly meaning: () => ComparisonView['meaning'];
  readonly search: RunSearch;
  readonly switching: Switching;
}
const running = new WeakMap<object, Capabilities>();

/** The import waits for the app to settle after start, then looks for what's new now and then. */
const IMPORT_AFTER_MS = 10_000;
const IMPORT_EVERY_MS = 10 * 60_000;

/** The recorder of this session; none where no daemon runs it (tests, a plain terminal session). */
export const capabilityUsesOf = (session: object): RunUses | undefined => running.get(session)?.recorder;

/** The search for a run of this session; none where no daemon runs it. */
export const runSearchOf = (session: object): RunSearch | undefined => running.get(session)?.search;

/** Whether your agents work through the search, and Beluga's proposal to (Settings › Experimental). */
export function switchingOf(session: object): Switching {
  const here = running.get(session);
  if (!here) throw new Error('This switch lives in the Beluga desktop app (its daemon).');
  return here.switching;
}

export function capabilityReportOf(session: object, days: ReportDays, fresh?: boolean): CapabilityReport {
  const here = running.get(session);
  if (!here) throw new Error('The report on your tools and skills lives in the Beluga desktop app (its daemon).');
  return here.report(days, fresh);
}

/** Beluga's own connections to your MCP servers (Settings › Experimental). */
export function ownConnectionsOf(session: object): OwnConnections {
  const here = running.get(session);
  if (!here) throw new Error('Beluga’s own connections live in the Beluga desktop app (its daemon).');
  return here.own;
}

/** How well the search would have found what your agents used (Settings › Experimental). */
export function comparisonViewOf(session: Host['session'] & object): ComparisonView {
  const here = running.get(session);
  if (!here) throw new Error('The comparison lives in the Beluga desktop app (its daemon).');
  const on = experimentOn(session.store.getState().prefs.experiments, 'capabilities');
  return { on, busy: on && here.comparison.busy, ...here.comparison.view(), meaning: here.meaning(), decision: decisionModelView(session) };
}

interface Host {
  readonly session: Pick<Session, 'backend' | 'env' | 'toast' | 'local' | 'store' | 'setPrefs'>;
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
  const signIns = new SignIns(new SignInFile(kept(SIGN_IN_FILE)));
  const vars = (folder: string): NodeJS.ProcessEnv => ({ ...process.env, ...host.session.env.envFor({ dir: folder }, { claude: true }) });
  const here = (folder: string | undefined): Array<{ name: string; root: string }> => folders().filter((p) => p.root === folder);
  const skillsAt = (folder: string | undefined, at: string | undefined): Array<{ name: string; root: string }> => here(folder).map((p) => ({ ...p, root: at ?? p.root }));
  // Only the search has a limit: it reads a skill for the agent.
  const limits = (folder: string | undefined): SkillLimits => skillLimits(projects, folder);
  const own = ownConnections(host, signIns, ownerSources({
    agent: () => host.session.backend,
    vars,
    home: os.homedir(),
    claudeSkills: (folder, at) => claudeSkills(claudeHome(), skillsAt(folder, at), limits(folder)),
    skillsLeftOut: (folder, at) => leftOut(claudeHome(), skillsAt(folder, at)[0], limits(folder)),
    codexSkillsAt: async (at) => (await codexSkillsOnDisk({ ...places(), projects: [{ name: path.basename(at), root: at }], limits: limits(projectOf(at)) })).filter((s) => s.from === 'project'),
    codexChanged: (folder) => [codexConfigAt(codexHome()), codexConfigAt(path.join(folder, '.codex'))].join(),
    moreServers: () => hasMoreServers(),
    codexSkills: (folder) => codexSkills(() => host.session.backend?.skillSetups?.(here(folder).map((p) => p.root), 'codex') ?? Promise.reject(new Error('Codex isn’t running here.')), { ...places(), projects: here(folder), limits: limits(folder) }),
    accounts: (url) => signIns.accounts(url),
  }), byReach(mcpLinks({ vars, home: os.homedir(), fetchFor: (s) => signIns.fetchFor(s), secretsFor: (s) => signIns.secretsFor(s) }), connectorLinks({
    list: async () => (await host.session.backend?.mcpConnectors?.()) ?? [],
    call: (server, tool, args) => host.session.backend?.mcpConnectorCall?.(server, tool, args) ?? Promise.reject(new Error('Claude Code isn’t running here.')),
  })));
  const decision = pickedDecisionModel(host.session);
  const { feature, ranker } = meaning(host, decision, () => comparison.soon());
  const clean = wordsCleaner(() => host.session.env.secretValues());
  const past = new PastAsks({ claudeHome: claudeHome(), codexHome: codexHome(), servers, projectOf, yours: (call) => log.get(call) !== undefined, clean });
  const comparison: SilentComparison = new SilentComparison({
    on: capabilitiesOn(host),
    log: new AskFile({ file: kept(ASK_FILE) }),
    ranker,
    clean,
    decision: () => decision()?.id,
    catalog: (project) => settledCatalog(own, project),
    past: {
      // The record of used capabilities says which past calls are yours: it's read first.
      read: async (keep, goOn) => {
        await importer.run();
        if (goOn()) await past.read(keep, goOn);
      },
      forget: () => past.forget(),
    },
  });
  const follow = (): void => {
    feature.follow();
    comparison.follow();
  };
  follow();
  const unfollow = host.store.subscribe(follow);
  const choice = new CapabilitySwitch(new SwitchFile(kept(SWITCH_FILE)));
  const search = agentSearch(host, { choice, own, ranker, best: () => comparison.view().best, projectOf });
  const { switching, stop: stopSwitching } = switchingFor(host, { choice, own, comparison, report: () => reporter.report(REPORT_DAYS), hooks: () => mcpHooks({ vars: process.env }) });
  void comparison.run().then(() => switching.look());
  // Servers take a while to start the first time: not while your first message waits.
  if (choice.choice.on) void own.catalog?.servers(folders().map((p) => p.root)).then((list) => own.catalog?.warm(list.filter((s) => !s.server.off))).catch(() => undefined);
  running.set(host.session, {
    own,
    search,
    switching,
    comparison,
    meaning: () => (addonFor() ? feature.status() : { state: 'unsupported' }),
    recorder: new CapabilityRecorder({ log, servers, skills, projectOf, comparison }),
    report: (days, fresh) => {
      // Opened before the first import began: it begins now.
      if (importer.importing) void importer.run();
      return reporter.report(days, fresh);
    },
  });
  const timers = [setTimeout(() => void importer.run(), IMPORT_AFTER_MS), setInterval(() => void importer.run().then(() => comparison.run()).then(() => switching.look()).catch(() => undefined), IMPORT_EVERY_MS)];
  for (const t of timers) t.unref();
  return () => {
    for (const t of timers) clearTimeout(t);
    stopSwitching();
    unfollow();
    importer.stop();
    comparison.close();
    own.close();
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
  // Beside the made-up servers, those a test writes in a home of the demo's own. Never yours.
  const home = path.join(belugaHome(), 'demo-agents');
  const signIns = new SignIns(new SignInFile(path.join(home, SIGN_IN_FILE)));
  const own = ownConnections(host, signIns, {
    servers: async () => [...DEMO_SERVERS, ...claudeServers(undefined, { vars: {}, home, managed: path.join(home, 'managed.json') })],
    skills: async () => [],
    accounts: (url) => signIns.accounts(url),
  }, demoLinks(mcpLinks({ vars: () => process.env, home, fetchFor: (s) => signIns.fetchFor(s), secretsFor: (s) => signIns.secretsFor(s) })));
  const comparison = demoComparison({ on: capabilitiesOn(host), catalog: () => demoCatalog(own), decision: pickedDecisionModel(host.session), ready: () => existsSync(path.join(home, 'search-ready')) });
  comparison.follow();
  const unfollow = host.store.subscribe(() => comparison.follow());
  const choice = new CapabilitySwitch(new SwitchFile(null));
  const search = agentSearch(host, { choice, own, ranker: new CapabilityRanker({ semantic: () => undefined, failed: () => undefined }), best: () => undefined, projectOf: () => undefined });
  const { switching, stop } = switchingFor(host, { choice, own, comparison, report: () => reporter.report(REPORT_DAYS), hooks: () => ['mcp__github__.*'] });
  running.set(host.session, { own, search, switching, comparison, meaning: () => ({ state: 'ready' }), recorder: new CapabilityRecorder({ log, servers: () => [], skills: { nameOf: () => undefined }, projectOf: () => undefined }), report: (days, fresh) => reporter.report(days, fresh) });
  return () => {
    stop();
    unfollow();
    comparison.close();
    own.close();
    running.delete(host.session);
  };
}

/** The method a search uses: the best of the comparison, without what it learned there. */
const methodOf = (best: ComparedMethod | undefined): RankMethod => (best ? ((ADAPTIVE[best] ?? best) as RankMethod) : 'hybrid');

const WHY: Readonly<Partial<Record<ConnectionRow['status'], SearchSwitchView['stays'][number]['why']>>> = { 'needs-auth': 'sign-in', failed: 'failed', starting: 'starting' };

/** The days of use that say what your agents have now. */
const REPORT_DAYS = 30;

function switchingFor(host: Host, deps: { readonly choice: CapabilitySwitch; readonly own: OwnConnections; readonly comparison: SilentComparison; readonly report: () => CapabilityReport; readonly hooks: () => readonly string[] }): { readonly switching: Switching; readonly stop: () => void } {
  const projects = (): Array<{ root: string; name: string }> => host.store.getState().projects.filter((p) => p.root).map((p) => ({ root: p.root, name: p.name }));
  const switching = new Switching({
    choice: deps.choice,
    available: capabilitiesOn(host),
    comparison: () => deps.comparison.view(),
    projects,
    setup: async () => {
      const { rows } = await deps.own.view();
      const here = rows.filter((r) => r.status !== 'off');
      const reached = new Set(here.filter((r) => r.status === 'connected' || r.status === 'ready').flatMap((r) => [fold(r.name), fold(r.name.replace(/ \(.*\)$/, ''))]));
      const stays = here.flatMap((r): SearchSwitchView['stays'] => {
        const why = WHY[r.status];
        return why ? [{ name: r.name, why }] : [];
      });
      // Only what goes away counts: a server that stays costs what it did, and a skill of Claude's own does too.
      const gone = deps.report().rows.filter((r) => r.runtime === 'claude' && !r.off && r.setUp !== false && ((r.level === 'server' && reached.has(fold(r.label))) || r.level === 'skill'));
      return { saves: gone.reduce((n, r) => n + (r.context?.tokens ?? 0), 0), stays, hooks: deps.hooks() };
    },
    show: (state) => host.store.dispatch({ type: 'search_switch', state }),
  });
  // Your own connections went on or off: the switch is there with them, or gone.
  let on = capabilitiesOn(host)();
  const look = (): void => void switching.look().catch(() => undefined);
  const stop = host.store.subscribe(() => {
    const now = capabilitiesOn(host)();
    if (now === on) return;
    on = now;
    look();
    void deps.comparison.run().then(look);
  });
  return { switching, stop };
}

function agentSearch(host: Host, deps: { readonly choice: CapabilitySwitch; readonly own: OwnConnections; readonly ranker: CapabilityRanker; readonly best: () => ComparedMethod | undefined; readonly projectOf: (cwd: string) => string | undefined }): AgentSearch {
  return new AgentSearch({
    choice: deps.choice,
    catalog: () => deps.own.catalog,
    rank: async (words, entries) => (await deps.ranker.over(entries).rank(words, methodOf(deps.best()))).ids,
    projectOf: deps.projectOf,
    say: (channel, text) => host.store.dispatch({ type: 'system', channel, level: 'warn', text }),
  });
}

function ownConnections(host: Host, signIns: SignIns, sources: CatalogSources, open: OpenLink): OwnConnections {
  return new OwnConnections({
    on: capabilitiesOn(host),
    watch: (listener) => host.store.subscribe(listener),
    folders: () => host.store.getState().projects.filter((p) => p.root).map((p) => p.root),
    signIns,
    sources,
    open,
  });
}

const capabilitiesOn = (host: Host) => (): boolean => experimentOn(host.store.getState().prefs.experiments, 'capabilities');

/** The catalog of a project once none of its servers still starts, so each method ranks the whole of it. Only for work that has time. */
async function settledCatalog(own: OwnConnections, project: string | undefined): Promise<RunCatalog | undefined> {
  const suites = belugaSuites();
  let catalog: RunCatalog | undefined;
  for (let tries = 0; tries < SETTLE_TRIES; tries++) {
    catalog = await own.catalog?.forRun({ requester: 'you', self: 'you', ...(project ? { folder: project } : {}) }, suites);
    if (!catalog?.starting) break;
  }
  return catalog;
}
const SETTLE_TRIES = 6;

/** One of the made-up servers never connects. The numbers show all the same: they're made up too. */
async function demoCatalog(own: OwnConnections): Promise<ComparedCatalog | undefined> {
  const whole = await settledCatalog(own, undefined);
  return whole && { entries: () => whole.entries(), idsOf: (id) => whole.idsOf(id) };
}

/** Ranking by meaning for your own runs: Ratel gets ready once the experiment is on, and its files go when nothing uses them. */
function meaning(host: Host, decision: () => DecisionModel | undefined, onReady: () => void): { readonly feature: SemanticFeature<SemanticIndex>; readonly ranker: CapabilityRanker } {
  const enabled = (): readonly string[] | undefined => host.store.getState().prefs.experiments;
  const on = capabilitiesOn(host);
  const feature = semanticFeature<SemanticIndex>({
    // No build for this computer (Windows on Arm, Linux with musl): BM25 is the one method.
    on: () => on() && addonFor() !== undefined,
    toast: (text, level) => host.session.toast(text, level),
    open: (onProgress) => openIndex({ onProgress }),
    onChange: ({ state }) => {
      if (state === 'ready') onReady();
    },
    fetched: () => existsSync(semanticDir()),
    remove: async () => {
      if (!ranksByMeaning(enabled())) await removeSemantic();
    },
    says: {
      preparing: 'Getting the search of your tools ready: a one-time download of about 139 MB.',
      ready: 'The search of your tools by meaning is ready.',
      failed: (error) => `The search of your tools by meaning could not get ready (${error}). The built-in search is used instead.`,
    },
  });
  const ranker = new CapabilityRanker({ semantic: feature.engine, decision, failed: (error) => host.session.toast(`The search of your tools by meaning failed (${error}). The built-in search is used instead.`, 'warn') });
  return { feature, ranker };
}

/** A claude.ai connector goes through Claude Code, everything else straight to the server. */
const byReach = (direct: OpenLink, connector: OpenLink): OpenLink => (server, events, signal) => (server.reach.kind === 'connector' ? connector : direct)(server, events, signal);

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
