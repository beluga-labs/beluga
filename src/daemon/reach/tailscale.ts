import { execFile } from '../../core/proc.js';
import { existsSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { belugaEnv } from '../../core/beluga-env.js';
import { TAILSCALE_UP } from '../../external/adapters/reach.js';
import { hostName, isLoopbackAddress } from '../web.js';

/**
 * `beluga web --tailscale`: the web port on the tailnet over https, through Tailscale Serve (nobody
 * off the tailnet reaches it). `tailscale serve --bg --https=443 http://127.0.0.1:7777`
 * puts it at https://<box>.<tailnet>.ts.net with Tailscale's own certificate.
 *
 * Who gets in (BLG-655, decided: trust your Tailscale login): Serve tells the web port who is
 * asking (Tailscale-User-Login). A request from your own login (this machine's) is let in without
 * a join link; anyone else on the tailnet needs one. Those headers are believed only from
 * tailscaled itself (loopback), under the ts.net name, and only while Serve is on.
 *
 * `beluga web --funnel` (BLG-2006) is the same address for the whole internet, through Tailscale Funnel: it never
 * changes, and Tailscale only passes the encrypted bytes on (the certificate is this computer's). tailscaled marks what
 * came that way (Tailscale-Funnel-Request), but an older one may not, so while Funnel is on every request under the
 * ts.net name counts as public: the password's gate, the strict join limits, and no login is believed.
 */

export const INSTALL_TAILSCALE = process.platform === 'win32' ? 'Install Tailscale from https://tailscale.com/download/windows and log in.' : process.platform === 'darwin' ? 'Install Tailscale from https://tailscale.com/download/mac (or `brew install tailscale`) and log in.' : 'Install it with `curl -fsSL https://tailscale.com/install.sh | sh`, then `sudo tailscale up`.';

/** The Mac app's own command line, when `tailscale` isn't on PATH. */
const MAC_APP_CLI = '/Applications/Tailscale.app/Contents/MacOS/Tailscale';

export interface TailscaleState {
  /** https://box.tailnet.ts.net */
  readonly url: string;
  /** This machine's Tailscale login: it gets in without a join link. Undefined on a tagged machine (nobody's). */
  readonly login?: string;
  /** Open to the whole internet (Funnel), not only the tailnet. */
  readonly funnel?: true;
}

/** What `tailscale status --json` says about this machine. */
export interface TailscaleSelf {
  readonly name: string;
  readonly login?: string;
}

type Run = (bin: string, args: readonly string[], timeoutMs?: number) => Promise<{ code: number; out: string; err: string }>;

const run: Run = (bin, args, timeoutMs = 30_000) =>
  new Promise((resolve, reject) => {
    execFile(bin, [...args], { windowsHide: true, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024 }, (err, out, errOut) => {
      if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') return reject(Object.assign(new Error('not found'), { code: 'ENOENT' }));
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code) : 1) : 0;
      resolve({ code, out: String(out), err: String(errOut) });
    });
  });

/** This machine on the tailnet, from `tailscale status --json`; a plain error when it isn't up. */
export function readSelf(json: string): TailscaleSelf {
  let status: { BackendState?: string; Self?: { DNSName?: string; UserID?: number }; User?: Record<string, { LoginName?: string }> };
  try {
    status = JSON.parse(json) as typeof status;
  } catch {
    throw new Error('Tailscale said something this Beluga can’t read. Is it up to date?');
  }
  if (status.BackendState !== 'Running') throw new Error(`Tailscale isn’t connected here (${status.BackendState ?? 'not running'}). Log in with ${TAILSCALE_UP} (or the Tailscale app), then try again.`);
  const name = (status.Self?.DNSName ?? '').replace(/\.$/, '').toLowerCase();
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name)) throw new Error('Tailscale gave this machine no name: turn on MagicDNS in the admin console (DNS), then try again.');
  const login = status.User?.[String(status.Self?.UserID)]?.LoginName;
  // A tagged machine belongs to no one ("tagged-devices"): nobody's login is trusted there.
  return { name, ...(login && login.includes('@') ? { login: login.toLowerCase() } : {}) };
}

/** What a failed `tailscale serve` means, in words that say what to do. */
export function serveProblem(text: string): string {
  const t = text.trim();
  if (/access denied|permission|operator|must be root/i.test(t)) return 'Tailscale needs your say-so to serve as you. Run once: `sudo tailscale set --operator=$USER`, then try again.';
  if (/https?.*(not enabled|disabled)|enable https|certificates/i.test(t)) return `Turn on HTTPS certificates for your tailnet (admin console › DNS › HTTPS Certificates), then try again.${t ? `\nTailscale said: ${t.split('\n')[0]}` : ''}`;
  return `tailscale serve didn't work: ${t || 'no reason given'}`;
}

/** What a failed `tailscale funnel` means. Not allowed yet, it prints a page to allow it on and waits there. */
export function funnelProblem(text: string): string {
  const t = text.trim();
  const page = /https:\/\/login\.tailscale\.com\/\S+/.exec(t)?.[0];
  if (page) return `Tailscale Funnel isn’t allowed for this computer yet. Allow it once at ${page}, then try again.`;
  if (/must be enabled|enable https|certificates/i.test(t)) return 'Turn on HTTPS certificates for your tailnet (admin console › DNS › HTTPS Certificates), then try again.';
  if (/node attribute|no-funnel|not available|not enabled/i.test(t)) return 'Tailscale Funnel isn’t allowed in your tailnet. Add the "funnel" node attribute (admin console › Access controls), then try again: https://tailscale.com/s/no-funnel';
  if (/shields-up/i.test(t)) return 'Tailscale blocks incoming connections here (shields up). Turn that off with `tailscale set --shields-up=false`, then try again.';
  if (/port \d+ is not allowed/i.test(t)) return 'Your tailnet doesn’t allow Funnel on port 443. Allow it in the admin console (Access controls), then try again.';
  return serveProblem(t).replace('tailscale serve didn', 'tailscale funnel didn');
}

/** Long enough for the command that works; one that waits for you in a browser is stopped, and its words say where to go. */
const FUNNEL_WAIT_MS = 20_000;

export interface TailscaleReachOptions {
  /** The tailscale program; default `tailscale` (or the Mac app's), BELUGA_TAILSCALE overrides. */
  readonly bin?: string;
  readonly run?: Run;
  readonly log?: (line: string) => void;
}

export class TailscaleReach {
  private current?: TailscaleState & { readonly name: string };

  constructor(private readonly opts: TailscaleReachOptions = {}) {}

  get state(): TailscaleState | undefined {
    return this.current ? { url: this.current.url, ...(this.current.login ? { login: this.current.login } : {}), ...(this.current.funnel ? { funnel: true } : {}) } : undefined;
  }

  /** The ts.net name the web port must answer to, while Serve or Funnel is on. */
  get host(): string | undefined {
    return this.current?.name;
  }

  /** The program to run, or a plain error saying how to install Tailscale. */
  private async tailscale(args: readonly string[], timeoutMs?: number): Promise<{ code: number; out: string; err: string }> {
    const exec = this.opts.run ?? run;
    const bins = this.opts.bin ? [this.opts.bin] : [belugaEnv('TAILSCALE') ?? 'tailscale', ...(process.platform === 'darwin' && existsSync(MAC_APP_CLI) ? [MAC_APP_CLI] : [])];
    for (const bin of bins) {
      try {
        return await exec(bin, args, timeoutMs);
      } catch (err) {
        if ((err as { code?: string }).code !== 'ENOENT') throw err;
      }
    }
    throw Object.assign(new Error(`Tailscale isn’t installed here. ${INSTALL_TAILSCALE}`), { code: 'NOT_INSTALLED' });
  }

  /** Run the tailscale program with these arguments (the factory's lock asks whois and status, BLG-1582). */
  ask(args: readonly string[]): Promise<{ code: number; out: string; err: string }> {
    return this.tailscale(args);
  }

  /** Who this machine is on the tailnet. */
  async self(): Promise<TailscaleSelf> {
    const status = await this.tailscale(['status', '--json']);
    if (status.code !== 0 && !status.out.trim()) throw new Error(`Tailscale isn’t running here: ${status.err.trim() || 'no answer'}. ${INSTALL_TAILSCALE}`);
    return readSelf(status.out);
  }

  /** Serve the web port (on this computer's loopback) on the tailnet; its https address. */
  async start(port: number): Promise<TailscaleState> {
    const self = await this.self();
    const served = await this.tailscale(['serve', '--bg', '--https=443', `http://127.0.0.1:${port}`]);
    if (served.code !== 0) throw new Error(serveProblem(served.err || served.out));
    this.current = { name: self.name, url: `https://${self.name}`, ...(self.login ? { login: self.login } : {}) };
    this.opts.log?.(`web: on the tailnet at ${this.current.url}`);
    return this.state!;
  }

  /** The same address for the whole internet (`tailscale funnel`). */
  async startFunnel(port: number): Promise<TailscaleState> {
    const self = await this.self();
    // Before it's asked for: from the moment it's open, nobody is taken for a tailnet login.
    this.current = { name: self.name, url: `https://${self.name}`, funnel: true };
    const served = await this.tailscale(['funnel', '--bg', '--https=443', `http://127.0.0.1:${port}`], FUNNEL_WAIT_MS).catch((err: unknown) => {
      this.current = undefined;
      throw err;
    });
    if (served.code !== 0) {
      this.current = undefined;
      throw new Error(funnelProblem(`${served.err}\n${served.out}`));
    }
    this.opts.log?.(`web: public through Tailscale Funnel at ${this.current.url}`);
    return this.state!;
  }

  /** Stop serving, on the tailnet or to everyone (`tailscale serve|funnel --https=443 off`). */
  async stop(how: 'serve' | 'funnel' = this.current?.funnel ? 'funnel' : 'serve'): Promise<void> {
    this.current = undefined;
    const off = await this.tailscale([how, '--https=443', 'off']).catch((err: unknown) => ({ code: 1, out: '', err: err instanceof Error ? err.message : String(err) }));
    // Nothing served there is fine: off is off.
    if (off.code !== 0 && !/not found|no serve config|nothing/i.test(off.err + off.out)) this.opts.log?.(`web: tailscale ${how} off: ${(off.err || off.out).trim()}`);
  }

  /**
   * The login of a request Serve vouches for as this machine's own, else undefined. Only from
   * tailscaled (loopback), only under the ts.net name, only while Serve is on.
   */
  trusted(req: IncomingMessage): string | undefined {
    const on = this.current;
    if (!on?.login || on.funnel || req.headers['tailscale-funnel-request'] !== undefined) return undefined;
    if (!isLoopbackAddress(req.socket.remoteAddress) || hostName(req.headers.host) !== on.name) return undefined;
    const login = req.headers['tailscale-user-login'];
    const who = (Array.isArray(login) ? login[0] : login)?.trim().toLowerCase();
    return who && who === on.login ? who : undefined;
  }
}

/** Whether this request may have come from anywhere: Funnel is on at its name, or tailscaled says it's Funnel's (turned on by hand). */
export function throughFunnel(reach: TailscaleReach, req: IncomingMessage): boolean {
  // The name a visitor asks for is theirs to choose, also through Funnel: what tailscaled writes itself decides.
  if (req.headers['tailscale-funnel-request'] !== undefined) return true;
  return reach.state?.funnel === true && (hostName(req.headers.host) === reach.host || req.headers['x-forwarded-for'] !== undefined);
}

/** Who a request through Funnel is: tailscaled writes the visitor's address itself. */
export function funnelVisitor(req: IncomingMessage): string {
  const from = req.headers['x-forwarded-for'];
  return `funnel:${(Array.isArray(from) ? from[0] : from)?.split(',').at(-1)?.trim() || (req.socket.remoteAddress ?? '?')}`;
}

/** What `beluga web --funnel` says. */
export function funnelWords(t: { readonly url: string; readonly link: { readonly url: string; readonly expiresAt: number } }, qr: readonly string[] = []): string {
  return `Beluga is public at ${t.url}
This address stays the same. Open this link in your browser to let it in (once, until ${new Date(t.link.expiresAt).toLocaleTimeString()}):

  ${t.link.url}
${qr.length ? `\n${qr.map((l) => `  ${l}`).join('\n')}\n` : ''}
What this exposes: the whole Beluga UI (your projects, terminals and Claude)
to anyone who has a join link and your password, from anywhere. The address alone
shows only a page that asks for a link. Tailscale passes the traffic on encrypted and
can't read it. \`beluga web --off\` closes it.
`;
}

/** What `beluga web --tailscale` says: the address (a QR of it, for the phone's browser) and who gets in. */
export function tailscaleWords(t: { readonly url: string; readonly login?: string; readonly link: { readonly url: string; readonly expiresAt: number } }, qr: readonly string[] = []): string {
  const own = t.login ? `Your own Tailscale login (${t.login}) gets in without a link, on any of your devices:` : 'This machine is tagged (it belongs to no one), so every browser needs a join link:';
  return `Beluga is on your tailnet at ${t.url}
${own}

  ${t.url}
${qr.length ? `\n${qr.map((l) => `  ${l}`).join('\n')}\n` : ''}
Anyone else on the tailnet needs a join link (once, until ${new Date(t.link.expiresAt).toLocaleTimeString()}):

  ${t.link.url}

Only your tailnet reaches it (Tailscale Serve). \`beluga web --off\` stops it.
`;
}
