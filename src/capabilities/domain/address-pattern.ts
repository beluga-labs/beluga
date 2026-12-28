import { wildcard } from './words.js';

/**
 * A `serverUrl` of Claude Code's lists of MCP servers against a server's address, part by part as
 * https://code.claude.com/docs/en/managed-mcp says: never as one text, where a path or a user name
 * could pass for the host. Pure.
 */

interface AddressPattern {
  readonly scheme: string;
  readonly host: string;
  /** Unset: the scheme's own, or every one when the host has a `*`. */
  readonly port?: string;
  /** Unset: every path. */
  readonly path?: string;
}

const PORTS: Readonly<Record<string, string>> = { http: '80', https: '443' };

/** `deny`: the spellings of one path that a server may take as the same (a slash at the end, a query, codes) are the same too. */
export function addressMatches(pattern: string, address: string, deny = false): boolean {
  const wanted = parse(pattern);
  // A rule that isn't an address allows nothing, and still denies what it's written like.
  if (!wanted || !URL.canParse(address)) return deny && wildcard(pattern).test(address);
  const url = new URL(address);
  const scheme = url.protocol.slice(0, -1);
  const port = url.port || PORTS[scheme] || '';
  if (!wildcard(wanted.scheme).test(scheme) || !wildcard(wanted.host).test(noDot(url.hostname))) return false;
  if (wanted.port === undefined ? !wanted.host.includes('*') && port !== PORTS[scheme] : !wildcard(wanted.port).test(port)) return false;
  if (wanted.path === undefined) return true;
  const { pathname, search } = url;
  const paths = deny ? [pathname + search, pathname, `${pathname}/`, pathname.replace(/\/+$/, '')].flatMap((p) => [p, decoded(p)]) : [pathname + search];
  return paths.some((p) => wildcard(wanted.path!).test(p));
}

function parse(pattern: string): AddressPattern | undefined {
  const [, scheme, host, port, path] = /^([a-z*][a-z0-9+.*-]*):\/\/(\[[^\]]*\]|[^/?#:@[\]]+)(?::([\d*]+))?([/?#].*)?$/is.exec(pattern) ?? [];
  if (!scheme || !host) return undefined;
  // As an address spells it: in small letters, and a name in other letters in its ASCII form.
  const plain = !host.includes('*') && URL.canParse(`https://${host}`) ? new URL(`https://${host}`).hostname : host.toLowerCase();
  return { scheme: scheme.toLowerCase(), host: noDot(plain), ...(port ? { port } : {}), ...(path ? { path } : {}) };
}

const noDot = (host: string): string => host.replace(/\.$/, '');

function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}
