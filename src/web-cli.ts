import WebSocket from 'ws';
import { SocketClient, type SocketLike } from './ipc/socket-client.js';
import { runningDaemon } from './daemon/files.js';
import { type WebArgs, splitWebArgs, sshWords } from './daemon/web.js';
import { type WebSessionInfo, WebSessions } from './daemon/web-sessions.js';
import { forgetWebConfig, readWebConfig } from './daemon/web-access.js';
import { publicWords } from './daemon/reach/public.js';
import { TailscaleReach, funnelWords, tailscaleWords } from './daemon/reach/tailscale.js';
import { WebPassword, passwordProblem } from './daemon/web-password.js';
import { readLine } from './cli/prompt.js';
import { qrLines } from './cli/qr.js';
import { type PhoneView, type WebConnectState, hasHome } from './shared/web-connect.js';
import { STEP_WORDS, aboutWords, clockWords, megabytes, phoneWords, troubleWords } from './shared/web-connect-words.js';

/**
 * `beluga web …`: `web` gives a join link from the Beluga that's running (opening its web port),
 * or, when none is, runs one here with it; `web sessions` lists the browsers let in, `web revoke
 * <id or name>` cuts one off, `web stop` closes the port.
 */

export const WEB_USAGE = `beluga web [--listen host:port] [--allow-host name] [--insecure-http]   a link that lets a browser in (opens the web port, 127.0.0.1:7777)
beluga web phone                                        connect an iPhone or Android phone: one code to scan, and it follows along
beluga web --public                                     a https link that works anywhere (a Cloudflare tunnel, a new address each time); a browser needs a join link and your password
beluga web --funnel                                     the same at an address that stays, and nobody in between can read (Tailscale Funnel)
beluga web --tailscale                                  https on your tailnet (Tailscale Serve); your own login gets in
beluga web --off                                        browser access off: the web port, the public link, Tailscale
beluga web link                                         another link from the Beluga that runs
beluga web sessions                                     the browsers let in
beluga web revoke <id or name>                          sign a browser out now
beluga web password [--clear]                           set or change the password browsers must give, or remove it
beluga web stop                                         close the web port`;

type Out = (text: string) => void;

const ago = (ms: number): string => {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 90) return 'just now';
  if (s < 90 * 60) return `${Math.round(s / 60)} min ago`;
  if (s < 36 * 3600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
};

export function formatSessions(sessions: readonly WebSessionInfo[], now = Date.now()): string {
  if (!sessions.length) return 'No browsers are let in. Run `beluga web` for a link.\n';
  return `${sessions.map((s) => `${s.id}  ${s.name.padEnd(24)}  joined ${new Date(s.createdAt).toLocaleDateString()}, last seen ${ago(now - s.lastSeenAt)}${s.locked ? ', locked (needs the password)' : ''}`).join('\n')}\n`;
}

/** All of what is piped in, without its last line break. */
async function pipedIn(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(Buffer.from(c as Buffer));
  return Buffer.concat(chunks).toString('utf8').replace(/\r?\n$/, '');
}

/** A new password: typed twice with nothing shown, or piped in (never an argument: those show in `ps` and the shell's history). */
async function askPassword(): Promise<string> {
  if (!process.stdin.isTTY) return pipedIn();
  const first = await readLine('New password for browsers (at least 10 characters, nothing shows as you type): ', { hidden: true });
  const problem = passwordProblem(first);
  if (problem) throw new Error(problem);
  if ((await readLine('The same again: ', { hidden: true })) !== first) throw new Error('The two were different. Nothing changed.');
  return first;
}

/** `beluga web password`: set, change or `--clear` it, in the Beluga that runs or for its next start. */
async function passwordCommand(rest: readonly string[], out: Out): Promise<void> {
  const clear = rest.includes('--clear');
  if (rest.length > (clear ? 1 : 0)) throw new Error('`beluga web password` asks for it (or reads it from a pipe). Don’t write it in the command: others could read it there.');
  const next = clear ? undefined : await askPassword();
  const client = await attach();
  try {
    if (next === undefined) {
      if (client) await client.call('web.password.clear');
      else {
        if (readWebConfig()?.public || readWebConfig()?.funnel) throw new Error('A public address needs its password. `beluga web --off` first.');
        new WebPassword().clear();
        new WebSessions().forgetAll();
      }
      return void out('Browsers need no password now, and every browser is signed out.\n');
    }
    if (client) await client.call('web.password.set', next);
    else {
      await new WebPassword().set(next);
      new WebSessions().lockAll();
    }
    out('Password set. Every browser asks for it: new ones with their link, and the ones let in before.\n');
  } finally {
    client?.close();
  }
}

/** `beluga web phone`: the same run as Connect a Phone in the app, told line by line until the phone is there. */
async function phoneCommand(out: Out): Promise<void> {
  const client = await attach();
  if (!client) throw new Error('Beluga isn’t running here. `beluga up` starts it.');
  try {
    let password: string | undefined;
    if (!(await client.call('web.sessions.list')).password.set) {
      if (!process.stdin.isTTY) throw new Error('Your phone gives a password, and there is none yet. Set one with `beluga web password`.');
      out('Your phone gives a password once. Choose one:\n');
      password = await askPassword();
    }
    const run = await client.call('web.connect.start', ...(password ? [{ password }] : []));
    const told = new Set<string>();
    const tell = (text: string): void => {
      if (told.has(text)) return;
      told.add(text);
      out(`${text}\n`);
    };
    let shown = 0;
    const show = async ({ way, phone }: WebConnectState): Promise<void> => {
      for (const s of way?.steps ?? []) {
        if (s.endedAt) tell(`  done in ${clockWords(s.endedAt - s.startedAt)}: ${STEP_WORDS[s.step]}${s.step === 'tool' && way?.bytes ? ` (${megabytes(way.bytes)})` : ''}`);
        else tell(`${STEP_WORDS[s.step]}… (usually ${aboutWords(s.usualMs)})`);
      }
      if (way?.trouble) {
        const { said, toDo } = troubleWords(way.trouble);
        tell(said);
        if (toDo) tell(toDo);
      }
      if (!phone || phone.at === 'way') return;
      if (phone.at === 'ready' && phone.link !== shown) {
        shown = phone.link;
        const link = await client.call('web.connect.link');
        if (link) out(`\n${qrLines(link.url).map((l) => `  ${l}`).join('\n')}\n\n  ${link.url}\n\n`);
      }
      tell(phoneWords(phone));
    };
    await new Promise<void>((resolve, reject) => {
      let line = Promise.resolve();
      const end = (p: PhoneView | undefined): boolean => !p || p.id !== run.id || p.at === 'done' || (p.at === 'in' && !hasHome(p.os));
      const look = (): void => {
        const now = client.store.getState().webConnect ?? {};
        line = line.then(() => show(now)).catch(reject);
        if (end(now.phone)) void line.then(off).then(resolve);
      };
      const off = client.store.subscribe(look);
      look();
    });
  } finally {
    client.close();
  }
}

async function attach(): Promise<SocketClient | undefined> {
  const info = runningDaemon();
  if (!info) return undefined;
  return SocketClient.connect({ url: `ws://127.0.0.1:${info.port}`, token: info.token, kind: 'cli', version: info.version, connect: (url) => new WebSocket(url) as unknown as SocketLike });
}

/**
 * Run a `web` command. Resolves to the web port's settings when Beluga should run here, in the
 * foreground, with it open (no Beluga was running); undefined once the command is done.
 */
export async function webCommand(argv: readonly string[], out: Out = (t) => void process.stdout.write(t)): Promise<{ web: WebArgs; rest: string[] } | undefined> {
  const [sub, ...rest] = argv;
  if (sub === 'sessions' || sub === 'revoke' || sub === 'stop') {
    const client = await attach();
    try {
      if (sub === 'sessions') {
        out(formatSessions(client ? (await client.call('web.sessions.list')).sessions : new WebSessions().list()));
      } else if (sub === 'revoke') {
        const name = rest.join(' ').trim();
        if (!name) throw new Error('Which browser? `beluga web sessions` lists them.');
        const gone = client ? await client.call('web.sessions.revoke', name) : new WebSessions().revoke(name);
        out(`${gone.name} is signed out${client ? ' and cut off' : ''}.\n`);
      } else {
        if (!client) return void out('Beluga isn’t running: its web port is closed.\n');
        await client.call('web.stop');
        out('The web port is closed. `beluga web` opens it again.\n');
      }
    } finally {
      client?.close();
    }
    return undefined;
  }
  if (sub === 'phone') {
    if (rest.length) throw new Error('`beluga web phone` takes nothing else.');
    await phoneCommand(out);
    return undefined;
  }
  if (sub === 'password') {
    await passwordCommand(rest, out);
    return undefined;
  }
  if (argv.includes('--off')) {
    if (argv.length > 1) throw new Error('`beluga web --off` takes nothing else.');
    const client = await attach();
    if (!client) {
      // Serve outlives Beluga (it's tailscaled's): stop it here too.
      const was = readWebConfig();
      if (was?.tailscale || was?.funnel) await new TailscaleReach().stop(was.funnel ? 'funnel' : 'serve');
      forgetWebConfig();
      return void out('Beluga isn’t running. Browser access stays off when it starts.\n');
    }
    try {
      await client.call('web.stop');
    } finally {
      client.close();
    }
    return void out('Browser access is off: the web port, any public address and Tailscale are closed. `beluga web` opens it again.\n');
  }
  const link = sub === 'link';
  const { web, rest: daemonArgs } = splitWebArgs(link ? rest : argv);
  const client = await attach();
  // `web link` only asks: run over ssh (`beluga connect`), it must never keep a Beluga in that session.
  if (!client && link) throw new Error('Beluga isn’t running here. `beluga up` starts it.');
  if (web.tailscale && web.funnel) throw new Error('--tailscale and --funnel share one address: pick one.');
  const askFirst = async (isSet: boolean, set: (password: string) => Promise<unknown>): Promise<void> => {
    if ((!web.public && !web.funnel) || isSet) return;
    if (!process.stdin.isTTY) throw new Error('A public address needs a password first. Set one with `beluga web password`.');
    out('A public address works from anywhere, so it needs a password besides the link.\n');
    await set(await askPassword());
  };
  if (!client) {
    const password = new WebPassword();
    await askFirst(password.isSet, (p) => password.set(p));
    return { web, rest: daemonArgs };
  }
  try {
    if (web.public || web.funnel) await askFirst((await client.call('web.sessions.list')).password.set, (p) => client.call('web.password.set', p));
    const listen = argv.some((a) => a.startsWith('--listen')) ? `${web.host.includes(':') ? `[${web.host}]` : web.host}:${web.port}` : undefined;
    const opts = { ...(listen ? { listen } : {}), ...(web.allowedHosts.length ? { allowHosts: [...web.allowedHosts] } : {}), ...(web.insecureHttp ? { insecureHttp: true } : {}) };
    if ((web.public || web.tailscale || web.funnel) && Object.keys(opts).length) await client.call('web.link', opts);
    if (web.tailscale) {
      const t = await client.call('web.tailscale', true);
      if (!t) throw new Error('Tailscale gave no address.');
      out(tailscaleWords(t, process.stdout.isTTY ? qrLines(t.url) : []));
      if (!web.public) return undefined;
    }
    if (web.funnel) {
      const f = await client.call('web.funnel', true);
      if (!f) throw new Error('Tailscale gave no address.');
      out(funnelWords(f, process.stdout.isTTY ? qrLines(f.link.url) : []));
      if (!web.public) return undefined;
    }
    if (web.public) {
      out('Opening a public link through Cloudflare…\n');
      const pub = await client.call('web.public', true);
      if (!pub) throw new Error('No public link came back.');
      return void out(publicWords(pub));
    }
    const { url, expiresAt } = await client.call('web.link', Object.keys(opts).length ? opts : undefined);
    out(`Open this link in your browser to let it in (once, until ${new Date(expiresAt).toLocaleTimeString()}):\n\n  ${url}\n\n${link ? '' : sshWords(new URL(url).origin)}`);
  } finally {
    client.close();
  }
  return undefined;
}
