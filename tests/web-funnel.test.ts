import { rmSync } from 'node:fs';
import { request } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { funnelProblem } from '../src/daemon/reach/tailscale.js';
import { WebAccess, webConfigPath } from '../src/daemon/web-access.js';
import { webSessionsPath } from '../src/daemon/web-sessions.js';
import { PASSWORD, type Reply, builtUi, cheapPassword } from './web-helpers.js';

/** `beluga web --funnel` (BLG-2006): as public as the Cloudflare link, so behind the same gate, and nobody's login counts. */

const NAME = 'box.tail1234.ts.net';
const OWN = 'kay@example.com';
const accesses: WebAccess[] = [];
afterEach(async () => {
  for (const w of accesses.splice(0)) await w.close();
  rmSync(webSessionsPath(), { force: true });
  rmSync(webConfigPath(), { force: true });
});

async function open(withPassword = true): Promise<{ web: WebAccess; port: number; ran: string[]; fail: { funnel?: string } }> {
  const ran: string[] = [];
  const fail: { funnel?: string } = {};
  const password = cheapPassword();
  if (withPassword) await password.set(PASSWORD);
  const run = async (_bin: string, args: readonly string[]) => {
    ran.push(args.join(' '));
    if (args[0] === 'status') return { code: 0, out: JSON.stringify({ BackendState: 'Running', Self: { DNSName: `${NAME}.`, UserID: 1 }, User: { 1: { LoginName: OWN } } }), err: '' };
    return args[0] === 'funnel' && fail.funnel ? { code: 1, out: '', err: fail.funnel } : { code: 0, out: '', err: '' };
  };
  const web = new WebAccess({ password, door: { adopt: () => undefined }, root: builtUi(), remember: false, tailscaleReach: { bin: 'tailscale', run } });
  accesses.push(web);
  await web.start({ port: 0 });
  return { web, port: Number(new URL(web.status().url!).port), ran, fail };
}

function ask(port: number, method: string, at: string, headers: Record<string, string> = {}, body?: string): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: at, method, headers: { host: NAME, 'x-forwarded-proto': 'https', accept: 'text/html', ...headers } }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const join = (port: number, secret: string, visitor: string, password?: string) => ask(port, 'POST', '/join', { origin: `https://${NAME}`, 'content-type': 'application/json', 'x-forwarded-for': visitor }, JSON.stringify({ secret, ...(password ? { password } : {}) }));

describe('the steady public address', () => {
  it('needs the password first, and believes no login, whoever says it', async () => {
    const bare = await open(false);
    await expect(bare.web.goFunnel()).rejects.toThrow('needs a password first');
    expect(bare.ran).toEqual([]);

    const { web, port, ran } = await open();
    const f = await web.goFunnel();
    expect(f.url).toBe(`https://${NAME}`);
    expect(ran.at(-1)).toBe(`funnel --bg --https=443 http://127.0.0.1:${port}`);
    // An older tailscaled doesn't mark what came through Funnel: the login counts for nothing there either.
    for (const mark of [{}, { 'tailscale-funnel-request': '?1' }] as Record<string, string>[]) {
      const page = await ask(port, 'GET', '/', { 'tailscale-user-login': OWN, ...mark });
      expect([page.status, page.body.toString().includes('Ask for a link')]).toEqual([401, true]);
    }
    expect((await ask(port, 'POST', '/unlock', { 'tailscale-user-login': OWN, origin: `https://${NAME}`, 'content-type': 'application/json' }, JSON.stringify({ password: PASSWORD }))).status).toBe(401);
    expect((await ask(port, 'GET', '/', { 'x-forwarded-proto': 'http' })).status).toBe(308);
    const secret = f.link.url.split('#')[1]!;
    expect((await join(port, secret, '203.0.113.9')).status).toBe(401);
    expect((await join(port, secret, '203.0.113.9', PASSWORD)).status).toBe(200);
    expect(() => web.clearPassword()).toThrow('needs its password');
    expect(web.status()).toMatchObject({ funnel: { url: f.url } });
  });

  it('counts wrong links by visitor, as strictly as the Cloudflare link', async () => {
    const { web, port } = await open();
    await web.goFunnel();
    for (let i = 0; i < 5; i++) expect((await join(port, 'x'.repeat(22), '203.0.113.9')).status).toBe(401);
    expect((await join(port, 'x'.repeat(22), '203.0.113.9')).status).toBe(429);
    expect((await join(port, 'x'.repeat(22), '198.51.100.1')).status).toBe(401);
    // The name a visitor asks for is theirs to choose: it doesn't make them local.
    for (const [host, seen] of [['localhost', { 'tailscale-funnel-request': '?1' }], [`127.0.0.1:${port}`, {}]] as [string, Record<string, string>][]) {
      const as = (secret: string) => ask(port, 'POST', '/join', { host, origin: `https://${host}`, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9', ...seen }, JSON.stringify({ secret }));
      expect((await as('y'.repeat(22))).status).toBe(429);
    }
  });

  it('turned on by hand behind Serve, it’s public all the same', async () => {
    const { web, port } = await open(false);
    await web.goTailscale();
    expect((await ask(port, 'GET', '/', { 'tailscale-user-login': OWN })).status).toBe(200);
    const page = await ask(port, 'GET', '/', { 'tailscale-user-login': OWN, 'tailscale-funnel-request': '?1' });
    expect([page.status, page.body.toString().includes('needs a password first')]).toEqual([401, true]);
  });

  it('closes again, and stays on the tailnet when it may not open', async () => {
    const { web, port, ran, fail } = await open();
    await web.goTailscale();
    fail.funnel = 'Funnel is not enabled on your tailnet.\nTo enable, visit:\n\n\thttps://login.tailscale.com/f/funnel?node=n1\n';
    await expect(web.goFunnel()).rejects.toThrow('https://login.tailscale.com/f/funnel?node=n1');
    expect(web.status().tailscale?.url).toBe(`https://${NAME}`);
    fail.funnel = undefined;
    await web.goFunnel();
    await web.stopTailscale();
    expect(ran.at(-1)).toBe('funnel --https=443 off');
    expect((await ask(port, 'GET', '/')).status).toBe(421);
  });

  it('says what to do when Tailscale refuses', () => {
    expect(funnelProblem('Funnel not available; HTTPS must be enabled. See https://tailscale.com/s/https.')).toContain('HTTPS certificates');
    expect(funnelProblem('Funnel not available; "funnel" node attribute not set. See https://tailscale.com/s/no-funnel.')).toContain('"funnel" node attribute');
    expect(funnelProblem('Access denied: serve config denied')).toContain('--operator');
  });
});
