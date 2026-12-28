import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { withLock } from '../../capabilities/adapters/file-lock.js';
import { carefulFetch } from '../../capabilities/adapters/careful-fetch.js';
import { type Asked, FOR_SECRETS, SignInFlow, issuerOf, renewTokens, whatItAsks } from '../../capabilities/oauth.js';
import { notSafe } from '../../capabilities/domain/server.js';
import type { ToolSignIn } from '../../shared/factory-tools.js';
import type { HomeOwner } from '../member-home.js';
import type { SavedTool, ToolSignInKept, ToolsBook } from './book.js';

/**
 * Signing in to a tool on a factory, for a member whose browser is on another computer. The factory
 * does it itself, the way Beluga does on your own computer (capabilities/oauth.ts), and keeps the
 * tokens in the owner's home: no agent and no run ever holds one (the relay adds it to each request).
 * The page sends the browser back to a door on the member's own computer (back-door.ts), which brings
 * the code here. A refresh token is in one store only, and one refresh runs at a time, also when two
 * Belugas use this folder.
 */

const SIGN_IN_MS = 10 * 60_000;
const CALL_MS = 15_000;
/** An access token this near its end is renewed before it is used. */
const EARLY_MS = 60_000;

interface Pending {
  readonly flow: SignInFlow;
  readonly asked: Asked;
  readonly at: number;
}

const timed = (send: FetchLike): FetchLike => (url, init) => send(url, { ...init, signal: AbortSignal.timeout(CALL_MS) });
/** To the tool's own server: a redirect is an answer, never followed. */
const toServer = timed((url, init) => fetch(url, { ...init, redirect: 'manual' }));
/** To the service that signs in: codes and tokens stay with it. */
const toService = timed(carefulFetch(FOR_SECRETS));

/** A page the member's browser may be sent to. Plain http only on a computer itself (a test's server). */
export const isSignInPage = (url: URL): boolean => notSafe(url) === undefined;

const same = (a: string, b: string): boolean => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

export class ToolSignIns {
  private readonly pending = new Map<string, Pending>();
  private readonly refreshing = new Map<string, Promise<string | undefined>>();

  constructor(
    private readonly book: ToolsBook,
    private readonly now: () => number = Date.now,
  ) {}

  /** Start: the page to open, or that the server asks for no sign-in. What it was signed in with stays until the new one is done. */
  async start(owner: HomeOwner, tool: SavedTool, redirect: string): Promise<ToolSignIn> {
    if (tool.config.kind !== 'web') throw new Error(`${tool.label} is a program: it has no sign-in page.`);
    const server = { url: tool.config.url };
    const asked = await whatItAsks(server, toServer);
    if (!asked) return { connected: true };
    const flow = new SignInFlow(redirect, randomBytes(24).toString('base64url'), asked.scope ? { scope: asked.scope } : {});
    const page = await flow.open(server, asked, toService).catch((err: unknown) => {
      // The server's own words may hold anything: only what kind of no it was is told.
      const closed = /registration|register/i.test(err instanceof Error ? err.message : '');
      throw new Error(closed ? `${tool.label} only takes sign-ins from apps it knows, and Beluga on a factory isn’t one yet.` : `${tool.label} didn’t give a page to sign in on. Try again later.`);
    });
    this.pending.set(keyOf(owner, tool.id), { flow, asked, at: this.now() });
    return { url: page.href, iss: true };
  }

  /** The page's answer, brought back by the member's own computer. Good once, for the sign-in that was started. */
  async finish(owner: HomeOwner, tool: SavedTool, back: { readonly code: string; readonly state: string; readonly iss?: string | null }): Promise<void> {
    const key = keyOf(owner, tool.id);
    const p = this.pending.get(key);
    if (!p || tool.config.kind !== 'web' || this.now() - p.at > SIGN_IN_MS || !same(back.state, p.flow.nonce)) throw new Error('No sign-in is waiting for that answer. Start it again.');
    this.pending.delete(key);
    const { flow } = p;
    // An older app doesn't bring who answered: null says that nobody was named.
    flow.checkSender(back.iss ?? undefined, back.iss !== undefined);
    await flow.finish({ url: tool.config.url }, p.asked, back.code, toService);
    // Removed while the page was open: nothing is kept.
    this.book.need(owner, tool.id);
    const { client, given, discovery } = flow;
    if (!given || !client) throw new Error('The sign-in gave nothing to sign in with. Start it again.');
    this.book.setSignIn(owner, tool.id, { client: { ...client }, tokens: { ...given }, redirect: flow.redirectUrl, at: this.now(), ...(discovery ? { discovery } : {}) });
  }

  /** The token for a request now, renewed when it is near its end or was `refused`. None: not signed in (any more). Throws when its server only didn't answer. */
  async bearer(owner: HomeOwner, tool: SavedTool, refused?: string): Promise<string | undefined> {
    const kept = this.book.secret(owner, tool.id).signIn;
    if (!kept) return undefined;
    const good = this.good(kept, refused);
    if (good) return good;
    if (!refreshOf(kept)) return refused === undefined && this.ends(kept) > this.now() ? kept.tokens.access_token : undefined;
    const key = keyOf(owner, tool.id);
    const going = this.refreshing.get(key) ?? withLock(this.book.lockOf(owner, tool.id), CALL_MS * 2, () => this.refresh(owner, tool, refused)).finally(() => this.refreshing.delete(key));
    this.refreshing.set(key, going);
    return going;
  }

  /** Signed out here at once; the server hears it when it takes that. */
  async forget(owner: HomeOwner, tool: SavedTool): Promise<void> {
    this.pending.delete(keyOf(owner, tool.id));
    const kept = this.book.secret(owner, tool.id).signIn;
    if (!kept) return;
    this.book.setSignIn(owner, tool.id, undefined);
    await revoke(kept).catch(() => undefined);
  }

  private ends(kept: ToolSignInKept): number {
    const { expires_in: lasts } = kept.tokens;
    return lasts === undefined ? Infinity : kept.at + Number(lasts) * 1000;
  }

  /** Its token, when that one is still worth sending. */
  private good(kept: ToolSignInKept, refused: string | undefined): string | undefined {
    const token = kept.tokens.access_token;
    // Turned down, and another one since: someone renewed it meanwhile.
    return token !== refused && this.ends(kept) - this.now() > EARLY_MS ? token : undefined;
  }

  /** Alone in this folder: what is kept is read again, as another Beluga may have spent the refresh token just now. */
  private async refresh(owner: HomeOwner, tool: SavedTool, refused: string | undefined): Promise<string | undefined> {
    const kept = this.book.secret(owner, tool.id).signIn;
    const good = kept && this.good(kept, refused);
    if (good) return good;
    const refreshToken = kept && refreshOf(kept);
    if (!kept || !refreshToken) return undefined;
    const issuer = kept.discovery ? issuerOf(kept.discovery as Parameters<typeof issuerOf>[0]) : undefined;
    const tokens = issuer ? await renewTokens({ client: kept.client, refreshToken, issuer }, toService) : 'refused';
    // Signed out or signed in anew meanwhile: that one counts.
    const now = this.book.secret(owner, tool.id).signIn;
    if (now?.tokens.access_token !== kept.tokens.access_token) return now?.tokens.access_token;
    // The server says it is over: it asks for a new sign-in.
    this.book.setSignIn(owner, tool.id, tokens === 'refused' ? undefined : { ...kept, tokens: { ...tokens }, at: this.now() });
    return tokens === 'refused' ? undefined : tokens.access_token;
  }
}

const refreshOf = (kept: ToolSignInKept): string | undefined => (typeof kept.tokens.refresh_token === 'string' ? kept.tokens.refresh_token : undefined);
const keyOf = (owner: HomeOwner, id: string): string => `${owner} ${id}`;

/** RFC 7009, where the server names an address for it. */
async function revoke(kept: ToolSignInKept): Promise<void> {
  const about = (kept.discovery as { authorizationServerMetadata?: { revocation_endpoint?: string } } | undefined)?.authorizationServerMetadata;
  if (!about?.revocation_endpoint || !isSignInPage(new URL(about.revocation_endpoint))) return;
  const { client_id, client_secret } = kept.client as { client_id?: string; client_secret?: string };
  await toService(about.revocation_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: refreshOf(kept) ?? kept.tokens.access_token, ...(client_id ? { client_id } : {}), ...(client_secret ? { client_secret } : {}) }) });
}
