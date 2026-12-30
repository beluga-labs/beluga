import { z } from 'zod';
import type { GhRunner, GitHubRepo } from '../../workspaces/github.js';
import { linearKeyProblem } from '../../shared/tracker-keys.js';
import { botOf } from '../sentinel/bot.js';
import type { Sentinel } from '../sentinel/model.js';
import { type OutsideAsk, OutsideRefusal } from '../sentinel/outside.js';
import type { BotDeps } from './bots.js';
import { type Connector, type ConnectorDeps, type Heard, OutsideError, type WebFetch, said } from './connector.js';
import { DiscordConnector, discordInvite, whoOnDiscord } from './discord.js';
import type { GatewayDeps } from './discord-gateway.js';
import { type OutsideSaved, type SavedBot, type SavedRepo, loadOutside, saveOutside } from './files.js';
import { GitHubConnector, isPublic, whoOnGitHub } from './github.js';
import { LinearConnector, whoOnLinear } from './linear.js';
import { CONNECTED_APPS, type ConnectedApp, type OutsideAppView, type OutsideLink, type OutsideView, type OwnerCode, type RepoAnswer, canGoOutside } from './model.js';
import { OwnerCodes } from './owner-code.js';
import { TELEGRAM_TOKEN, TelegramConnector, whoOnTelegram } from './telegram.js';
import { whaleMeant, whoIsHere } from './words.js';

/**
 * The connectors together (docs/outside.md): which run now, whose message goes to which whale, and
 * the answer back. Each one runs only while it is connected and a whale is let there. The rule about
 * whose words count is the pod's (core/sentinel/outside.ts); here is only who wrote them.
 */

/** Your computers tell each other which accounts they listen with, so one of them does. */
export const HERE = 'outside.here';
const repoAccount = (r: Pick<SavedRepo, 'owner' | 'repo'>): string => `github:${r.owner}/${r.repo}`.toLowerCase();
const HereMsg = z.object({ listens: z.array(z.string().max(250)).max(40) });

const TAKEN_KEPT = 1_000;
const LAST_KEPT = 300;
const PLACES_KEPT = 200;
const REPOS_MAX = 20;
/** Posts to people who aren't you, in one conversation in an hour. */
const OTHERS_POSTS = 30;
const HOUR = 3_600_000;

type BotApp = 'discord' | 'telegram';

export interface OutsideServiceDeps {
  /** ~/.beluga/outside.json (null: memory only). */
  readonly file: string | null;
  readonly now?: () => number;
  readonly dispatch: (outside: OutsideView) => void;
  readonly whales: () => readonly Sentinel[];
  readonly hear: (ask: OutsideAsk) => Promise<string | undefined>;
  readonly gh: GhRunner;
  readonly repoOf: (projectId: string) => Promise<GitHubRepo | undefined>;
  readonly fetch: WebFetch;
  /** The key a tasks board syncs with. */
  readonly boardKey?: () => string | undefined;
  readonly linearBase?: string;
  readonly connect?: GatewayDeps['connect'];
  /** Your other computers: this one's address, and a word to them all (or to one). */
  readonly own?: () => { readonly address: string; send(channel: string, payload: unknown, to?: string): void } | undefined;
  readonly log?: (line: string) => void;
  /** The demo: nothing is asked of anyone, every sign-in is a pretend one. */
  readonly pretend?: boolean;
}

interface Running {
  readonly connector?: Connector;
  readonly link: OutsideLink;
  readonly error?: string;
}

const isBot = (app: ConnectedApp): app is BotApp => app === 'discord' || app === 'telegram';

export class OutsideService {
  private saved: OutsideSaved;
  private readonly running = new Map<ConnectedApp, Running>();
  private readonly troubles = new Map<string, string>();
  private readonly codes: OwnerCodes;
  private readonly theirs = new Map<string, readonly string[]>();
  private readonly posted = new Map<string, readonly number[]>();
  private codeTimer?: ReturnType<typeof setTimeout>;
  private started = false;
  private shown = '';
  private told = '';

  constructor(private readonly deps: OutsideServiceDeps) {
    this.saved = loadOutside(deps.file);
    this.codes = new OwnerCodes(() => this.now());
  }

  private now = (): number => this.deps.now?.() ?? Date.now();

  start(): void {
    this.started = true;
    this.refresh();
  }

  stop(): void {
    this.started = false;
    clearTimeout(this.codeTimer);
    for (const app of CONNECTED_APPS) this.halt(app);
  }

  /** Every token here: masked wherever text leaves this computer. */
  secretValues(): string[] {
    const { linear, discord, telegram } = this.saved;
    return [linear?.key, discord?.token, telegram?.token].filter((x): x is string => Boolean(x));
  }

  // ---- connecting

  async connect(app: ConnectedApp, key?: string): Promise<{ readonly as: string }> {
    const token = key?.trim();
    const made = await this.signIn(app, token);
    this.halt(app);
    this.save(made.saved);
    this.refresh();
    return { as: made.as };
  }

  private async signIn(app: ConnectedApp, token: string | undefined): Promise<{ readonly as: string; readonly saved: Partial<OutsideSaved> }> {
    const { gh, fetch, linearBase: base, pretend } = this.deps;
    switch (app) {
      case 'github': {
        const me = pretend ? { id: '1', name: 'you' } : await whoOnGitHub(gh);
        // Another account than before: the repositories were picked as someone else.
        const repos = this.saved.github?.me.id === me.id ? this.saved.github.repos : [];
        return { as: me.name, saved: { github: { me, repos } } };
      }
      case 'linear': {
        const use = token || this.deps.boardKey?.() || '';
        const problem = pretend ? undefined : linearKeyProblem(use);
        if (problem) throw new OutsideError(problem);
        const { workspace, ...me } = pretend ? { id: '1', name: 'you', workspace: 'Acme' } : await whoOnLinear({ fetch, key: use, ...(base ? { base } : {}) });
        return { as: me.name, saved: { linear: { key: use || 'pretend', me, ...(workspace ? { workspace } : {}) } } };
      }
      case 'discord': {
        if (!token) throw new OutsideError('Paste the bot’s token');
        const bot = pretend ? { id: '1', name: 'pod' } : await whoOnDiscord({ fetch, token });
        return { as: bot.name, saved: { discord: this.botWith('discord', token, bot) } };
      }
      case 'telegram': {
        if (!token) throw new OutsideError('Paste the bot’s token');
        if (!pretend && !TELEGRAM_TOKEN.test(token)) throw new OutsideError('That doesn’t look like a whole token: copy it again');
        const bot = pretend ? { id: '1', name: 'your_pod_bot' } : await whoOnTelegram({ fetch, token });
        return { as: bot.name, saved: { telegram: this.botWith('telegram', token, bot) } };
      }
    }
  }

  /** The same bot with a new token keeps who you are there. */
  private botWith(app: BotApp, token: string, bot: SavedBot['bot']): SavedBot {
    const was = this.saved[app];
    return was?.bot.id === bot.id ? { ...was, token, bot } : { token, bot, places: [] };
  }

  disconnect(app: ConnectedApp): void {
    this.halt(app);
    this.codes.end(app);
    this.save({ [app]: undefined });
    this.refresh();
  }

  /** A code that links your account there. The page shows it; it never enters the state. */
  ownerCode(app: BotApp): OwnerCode {
    const bot = this.saved[app];
    if (!bot) throw new Error('Connect the bot first');
    const { code, until } = this.codes.make(app);
    // It listens for the code, also when no whale is let there yet; and not for longer.
    clearTimeout(this.codeTimer);
    this.codeTimer = setTimeout(() => this.refresh(), until - this.now() + 1_000);
    this.codeTimer.unref?.();
    this.refresh();
    return { code, until, ...(app === 'telegram' ? { link: `https://t.me/${bot.bot.name}?start=${code}` } : {}) };
  }

  /** Listen in a project's repository, or not. A public one asks once first (`agreed`). */
  async setRepo(projectId: string, on: boolean, agreed: boolean): Promise<RepoAnswer> {
    const github = this.saved.github;
    if (!github) return { ok: false, error: 'Connect GitHub first' };
    const rest = github.repos.filter((r) => r.projectId !== projectId);
    this.troubles.delete(projectId);
    if (!on) {
      this.save({ github: { ...github, repos: rest } });
      this.refresh();
      return { ok: true };
    }
    if (rest.length >= REPOS_MAX) return { ok: false, error: `Whales listen in ${REPOS_MAX} repositories at most` };
    const repo = await this.deps.repoOf(projectId);
    if (!repo) return { ok: false, error: 'This project isn’t on GitHub' };
    if (rest.some((r) => r.host === repo.host && r.owner === repo.owner && r.repo === repo.repo)) return { ok: false, error: 'Another project of yours has the same repository, and it is on already' };
    // Your user id is another one on each GitHub.
    if (repo.host !== 'github.com') return { ok: false, error: 'Only repositories on github.com, for now' };
    const open = this.deps.pretend ? false : await isPublic(this.deps.gh, repo);
    if (open && !agreed) return { ok: false, public: true, name: `${repo.owner}/${repo.repo}` };
    const next: SavedRepo = { projectId, host: repo.host, owner: repo.owner, repo: repo.repo, ...(open ? { public: true } : {}) };
    // Read again: something may have changed while GitHub was asked.
    const now = this.saved.github;
    if (!now) return { ok: false, error: 'Connect GitHub first' };
    this.save({ github: { ...now, repos: [...now.repos.filter((r) => r.projectId !== projectId), next] } });
    this.refresh();
    return { ok: true };
  }

  // ---- your other computers

  heardOwn(from: string, channel: string, payload: unknown): void {
    if (channel !== HERE) return;
    const m = HereMsg.safeParse(payload);
    if (!m.success) return;
    this.theirs.set(from, m.data.listens);
    this.refresh();
  }

  sibling(address: string, up: boolean): void {
    if (up) return void this.deps.own?.()?.send(HERE, { listens: this.wants() }, address);
    if (this.theirs.delete(address)) this.refresh();
  }

  /** The accounts this computer would listen with. */
  private wants(): string[] {
    return CONNECTED_APPS.filter((app) => this.wanted(app)).flatMap((app) => this.accounts(app));
  }

  /** What it listens to, by a name every computer of yours gives it: the bot, you in Linear, each repository. */
  private accounts(app: ConnectedApp): string[] {
    const s = this.saved;
    if (app === 'github') return (s.github?.repos ?? []).map(repoAccount);
    return [`${app}:${(isBot(app) ? s[app]?.bot.id : s[app]?.me.id) ?? ''}`];
  }

  /** Another computer of yours listens to this too: the first by address goes on. */
  private isElsewhere(account: string): boolean {
    const me = this.deps.own?.()?.address;
    return me !== undefined && [...this.theirs].some(([address, listens]) => listens.includes(account) && address < me);
  }

  // ---- which run

  private whalesOn(app: ConnectedApp): Sentinel[] {
    return this.deps.whales().filter((w) => canGoOutside(w) && w.outside?.apps.includes(app));
  }

  private wanted(app: ConnectedApp): boolean {
    if (!this.saved[app]) return false;
    if (isBot(app) && this.codes.waits(app)) return true;
    return this.whalesOn(app).length > 0 && (app !== 'github' || Boolean(this.saved.github?.repos.length));
  }

  /** Start and stop what should run now, and show it. */
  refresh(): void {
    if (!this.started) return;
    for (const app of CONNECTED_APPS) {
      const now = this.running.get(app);
      const want: OutsideLink = !this.saved[app] ? 'off' : !this.wanted(app) ? 'idle' : this.accounts(app).every((a) => this.isElsewhere(a)) ? 'standby' : 'connecting';
      if (want === 'connecting') {
        if (now?.connector) now.connector.update?.();
        else if (now?.link !== 'listening' || !this.deps.pretend) this.run(app);
      } else if (now?.connector || now?.link !== want) {
        this.halt(app);
        this.running.set(app, { link: want });
      }
    }
    this.tellOwn();
    this.show();
  }

  private tellOwn(): void {
    const listens = this.wants();
    const words = JSON.stringify(listens);
    if (words === this.told) return;
    this.told = words;
    this.deps.own?.()?.send(HERE, { listens });
  }

  /** The network came up: whoever is there hears it. */
  networkUp(): void {
    this.told = '';
    this.theirs.clear();
    this.refresh();
  }

  private run(app: ConnectedApp): void {
    this.running.set(app, { link: this.deps.pretend ? 'listening' : 'connecting' });
    if (this.deps.pretend) return;
    const base: ConnectorDeps = {
      now: this.now,
      heard: (h) => void this.hear(app, h, connector),
      state: (link, error) => {
        if (this.running.get(app)?.connector !== connector) return;
        this.running.set(app, { connector, link, ...(error ? { error } : {}) });
        this.show();
      },
      log: this.deps.log ?? (() => undefined),
    };
    const connector = this.make(app, base);
    this.running.set(app, { connector, link: 'connecting' });
    connector.start();
  }

  private make(app: ConnectedApp, base: ConnectorDeps): Connector {
    const { gh, fetch, linearBase, connect } = this.deps;
    const s = this.saved;
    switch (app) {
      case 'github':
        return new GitHubConnector({
          ...base,
          gh,
          me: s.github!.me,
          repos: () => (this.saved.github?.repos ?? []).filter((r) => !this.isElsewhere(repoAccount(r))),
          saw: (id, where, at) => this.changeRepo(id, { [where]: at }),
          trouble: (id, words) => {
            if (words) this.troubles.set(id, words);
            else this.troubles.delete(id);
            this.show();
          },
        });
      case 'linear':
        return new LinearConnector({ ...base, fetch, key: s.linear!.key, me: s.linear!.me, since: () => this.saved.linear?.since, saw: (since) => this.saved.linear && this.saved.linear.since !== since && this.save({ linear: { ...this.saved.linear, since } }), ...(linearBase ? { base: linearBase } : {}) });
      case 'discord':
        return new DiscordConnector({ ...base, ...this.botDeps('discord'), fetch, token: s.discord!.token, ...(connect ? { connect } : {}) });
      case 'telegram':
        return new TelegramConnector({ ...base, ...this.botDeps('telegram'), fetch, token: s.telegram!.token, offset: () => this.saved.telegram?.offset, sawTo: (offset) => this.changeBot('telegram', { offset }) });
    }
  }

  private botDeps(app: BotApp): Omit<BotDeps, keyof ConnectorDeps> {
    return {
      bot: this.saved[app]!.bot,
      owner: () => this.saved[app]?.me,
      known: (place) => this.saved[app]?.places.includes(place) ?? false,
      ownerIn: (place) => {
        const places = this.saved[app]?.places ?? [];
        if (!places.includes(place)) this.changeBot(app, { places: [...places, place].slice(-PLACES_KEPT) });
      },
      code: (from, text) => {
        const r = this.codes.take(app, text);
        if (r === 'no-code') return undefined;
        if (r === 'wrong') return 'That code isn’t right. Make a new one in Beluga: Settings › Connections › Whales.';
        this.changeBot(app, { me: from });
        // Told before a connector with nothing else to hear stops.
        setTimeout(() => this.refresh(), 5_000).unref?.();
        this.show();
        return `Hello ${from.name}. From now on I know this account is you.`;
      },
    };
  }

  private halt(app: ConnectedApp): void {
    const r = this.running.get(app);
    this.running.delete(app);
    r?.connector?.stop();
  }

  // ---- a message

  private async hear(app: ConnectedApp, h: Heard, from: Connector): Promise<void> {
    const key = `${app}:${h.key}`;
    if (this.saved.taken.includes(key)) return;
    // Kept before anything starts: a crash loses an answer, it never gives two.
    this.save({ taken: [...this.saved.taken, key].slice(-TAKEN_KEPT) });
    const post = async (text: string, whale?: string): Promise<void> => {
      if (this.running.get(app)?.connector !== from) return;
      if (!h.owner && !this.mayPost(`${app}:${h.place}`)) return;
      await h.post(text, whale).catch((err: unknown) => this.deps.log?.(`an answer didn’t reach ${app}: ${said(err)}`));
    };
    const here = this.whalesOn(app);
    // Someone else hears only of the ones that may answer them.
    const theirs = h.owner ? here : here.filter((w) => w.outside?.others);
    if (!here.length) return;
    const placeKey = `${app}:${h.place}`;
    const meant = whaleMeant(h.said, here, this.saved.last[placeKey]);
    if ('among' in meant) {
      const among = meant.among.filter((w) => theirs.includes(w));
      if (among.length) await post(whoIsHere(among, h.how));
      return;
    }
    const { whale } = meant;
    const name = botOf(whale).name;
    if (h.owner || theirs.includes(whale)) this.talkedTo(placeKey, whale.id);
    if (!meant.text) return post('I’m here. Write what you want to know after my name.', name);
    const done = h.working && (h.owner || theirs.includes(whale)) ? h.working() : undefined;
    try {
      const thread = h.owner ? await h.thread?.().catch(() => undefined) : undefined;
      const answer = await this.deps.hear({ app, key: h.key, whale: whale.id, text: meant.text, who: h.who, owner: h.owner, ...(thread ? { thread } : {}), ...(h.where ? { where: h.where } : {}), ...(h.url ? { url: h.url } : {}) });
      done?.();
      if (answer) await post(answer, name);
    } catch (err) {
      done?.();
      if (!(err instanceof OutsideRefusal)) this.deps.log?.(`a whale had no answer for ${app}`);
      await post(err instanceof OutsideRefusal ? err.message : 'I couldn’t answer that. Try again later.', name);
    }
  }

  private mayPost(place: string): boolean {
    const now = this.now();
    const recent = (this.posted.get(place) ?? []).filter((at) => now - at < HOUR);
    if (recent.length >= OTHERS_POSTS) return false;
    this.posted.set(place, [...recent, now]);
    return true;
  }

  private talkedTo(place: string, whale: string): void {
    if (this.saved.last[place] === whale) return;
    const { [place]: _was, ...others } = this.saved.last;
    this.save({ last: Object.fromEntries([...Object.entries(others), [place, whale] as const].slice(-LAST_KEPT)) });
  }

  // ---- kept, and shown

  private changeRepo(projectId: string, change: Partial<SavedRepo>): void {
    const { github } = this.saved;
    const was = github?.repos.find((r) => r.projectId === projectId);
    if (github && was && Object.entries(change).some(([k, v]) => was[k as keyof SavedRepo] !== v)) this.save({ github: { ...github, repos: github.repos.map((r) => (r.projectId === projectId ? { ...r, ...change } : r)) } });
  }

  private changeBot(app: BotApp, change: Partial<SavedBot>): void {
    const was = this.saved[app];
    if (was) this.save({ [app]: { ...was, ...change } });
  }

  private save(change: Partial<OutsideSaved>): void {
    this.saved = { ...this.saved, ...change };
    saveOutside(this.deps.file, this.saved);
  }

  private viewOf(app: ConnectedApp): OutsideAppView {
    const s = this.saved;
    const r = this.running.get(app);
    const state = { link: r?.link ?? (s[app] ? ('idle' as const) : ('off' as const)), ...(r?.error ? { error: r.error } : {}) };
    if (app === 'github') {
      if (!s.github) return state;
      const repos = s.github.repos.map((x) => ({ projectId: x.projectId, name: `${x.owner}/${x.repo}`, ...(x.public ? { public: true as const } : {}), ...(this.troubles.has(x.projectId) ? { trouble: this.troubles.get(x.projectId)! } : {}) }));
      return { ...state, as: s.github.me.name, me: s.github.me.name, repos };
    }
    if (app === 'linear') return s.linear ? { ...state, as: s.linear.workspace ?? s.linear.me.name, me: s.linear.me.name } : state;
    const bot = s[app];
    if (!bot) return state;
    return { ...state, as: bot.bot.name, ...(bot.me ? { me: bot.me.name } : {}), ...(app === 'discord' ? { invite: discordInvite(bot.bot.id) } : {}) };
  }

  private show(): void {
    if (!this.started) return;
    const view: OutsideView = { github: this.viewOf('github'), linear: this.viewOf('linear'), discord: this.viewOf('discord'), telegram: this.viewOf('telegram') };
    const words = JSON.stringify(view);
    if (words === this.shown) return;
    this.shown = words;
    this.deps.dispatch(view);
  }

  /** The demo: some of it connected already, with nobody on the other side. */
  seed(saved: Partial<OutsideSaved>): void {
    this.save(saved);
    this.refresh();
  }
}
