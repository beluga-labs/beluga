import type { DirectWords } from '@beluga/direct/direct.js';
import { ask } from '../../mac/src/direct/http.js';
import type { Link } from '../../mac/src/direct/link.js';

/** What a computer is asked before Beluga opens (src/daemon/web-start.ts and web-join.ts). Its answers are data: each part is looked at before it's used. */

export interface Door {
  readonly state: 'open' | 'locked' | 'out';
  readonly name: string;
  readonly build: string;
  readonly version: string;
  /** Milliseconds until it takes another password. */
  readonly wait?: number;
}
export type Secret = DirectWords & { readonly secret: string };
export interface Said {
  readonly status: number;
  readonly error?: string;
  readonly password?: boolean;
  /** Seconds. */
  readonly wait?: number;
  readonly direct?: Secret;
}

const MAX = 2 * 1024 * 1024;
const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');
const number = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
const list = (v: unknown, of: RegExp): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length < 200 && of.test(x)).slice(0, 12) : []);

async function call(link: Link, method: 'GET' | 'POST', path: string, body?: object): Promise<{ status: number; body: Record<string, unknown> }> {
  const streams = await link.open(5 * 60_000);
  const answer = await ask(await streams.ask(), { method, path, headers: [['accept', 'application/json'], ...(body ? ([['content-type', 'application/json']] as const) : [])], ...(body ? { body: new Blob([JSON.stringify(body)]) } : {}) });
  const reader = answer.body.getReader();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  for (let size = 0; ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((size += value.length) > MAX) throw new TypeError('That wasn’t an answer');
    parts.push(value);
  }
  try {
    const said = JSON.parse(await new Blob(parts).text()) as unknown;
    return { status: answer.status, body: said && typeof said === 'object' ? (said as Record<string, unknown>) : {} };
  } catch {
    return { status: answer.status, body: {} };
  }
}

export const nameOf = (v: unknown): string => text(v, 60).trim() || 'Your computer';
export const wordsOf = (v: unknown): DirectWords | undefined => {
  const w = (v ?? {}) as Partial<Record<keyof DirectWords, unknown>>;
  const computer = text(w.computer, 200);
  return /^[A-Za-z0-9+/=]{80,200}$/.test(computer) ? { computer, points: list(w.points, /^wss:\/\/[\w.-]+(?::\d+)?$/), ice: list(w.ice, /^stuns?:[\w.-]+(?::\d+)?$/) } : undefined;
};

/** How this phone stands there. Undefined: a Beluga that doesn't know the start page. */
export async function askDoor(link: Link): Promise<Door | undefined> {
  const { status, body } = await call(link, 'GET', '/__beluga/door');
  if (status !== 200 || !['open', 'locked', 'out'].includes(body.state as string)) return undefined;
  const wait = number(body.wait);
  return { state: body.state as Door['state'], name: nameOf(body.name), build: text(body.build, 16), version: text(body.version, 40), ...(wait ? { wait } : {}) };
}

/** What Beluga's page needs in it now. Undefined: it isn't let in. */
export async function askPage(link: Link): Promise<{ data: object; until: number; build: string; version: string } | undefined> {
  const { status, body } = await call(link, 'GET', '/__beluga/page');
  if (status !== 200 || !body.data || typeof body.data !== 'object') return undefined;
  return { data: body.data, until: number(body.until) ?? 0, build: text(body.build, 16), version: text(body.version, 40) };
}

export async function askWords(link: Link): Promise<DirectWords | undefined> {
  const { status, body } = await call(link, 'GET', '/__beluga/direct');
  return status === 200 ? wordsOf(body) : undefined;
}

export async function askHand(link: Link): Promise<string | undefined> {
  const { status, body } = await call(link, 'POST', '/__beluga/hand', {});
  return status === 200 && typeof body.code === 'string' ? body.code : undefined;
}

/** `/join` and `/home` with a code's word, `/unlock` with the password alone. */
export async function give(link: Link, path: '/join' | '/home' | '/unlock', what: object): Promise<Said> {
  const { status, body } = await call(link, 'POST', path, what);
  const direct = body.direct as { secret?: unknown } | undefined;
  const words = wordsOf(direct);
  const secret = text(direct?.secret, 60);
  const wait = number(body.wait);
  return { status, ...(typeof body.error === 'string' ? { error: body.error.slice(0, 300) } : {}), ...(body.password === true ? { password: true } : {}), ...(wait ? { wait } : {}), ...(words && /^[A-Za-z0-9+/=]{44}$/.test(secret) ? { direct: { ...words, secret } } : {}) };
}
