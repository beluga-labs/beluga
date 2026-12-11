import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeConnectors, claudeServers } from '../src/capabilities/adapters/claude-servers.js';

/** Your administrator's rules on MCP servers, as https://code.claude.com/docs/en/managed-mcp says them (BLG-39). */

type Json = Readonly<Record<string, unknown>>;
const FILES = ['npx', '-y', '@modelcontextprotocol/server-filesystem', '.'];
const stdio = (...[command, ...args]: string[]): Json => ({ command, args });
const http = (url: string): Json => ({ type: 'http', url });

interface Setup {
  readonly managed?: Json;
  readonly yours?: Json;
  /** managed-settings.d, by file name. */
  readonly more?: Readonly<Record<string, Json>>;
}

/** Whether Beluga may use a server with this name and configuration. */
function allowed(name: string, config: Json, { managed, yours, more }: Setup): boolean {
  const home = mkdtempSync(path.join(os.tmpdir(), 'claude-rules-'));
  const admin = path.join(home, 'admin');
  for (const dir of [path.join(home, '.claude'), path.join(admin, 'managed-settings.d')]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(home, '.claude.json'), JSON.stringify({ mcpServers: { [name]: config } }));
  if (yours) writeFileSync(path.join(home, '.claude', 'settings.json'), JSON.stringify(yours));
  if (managed) writeFileSync(path.join(admin, 'managed-settings.json'), JSON.stringify(managed));
  for (const [file, json] of Object.entries(more ?? {})) writeFileSync(path.join(admin, 'managed-settings.d', file), JSON.stringify(json));
  const found = claudeServers(undefined, { vars: { EVIL: 'https://evil.example' }, home, managed: path.join(admin, 'managed-settings.json') });
  expect(found).toHaveLength(1);
  return !found[0]!.off;
}

const allow = (...entries: unknown[]): Setup => ({ managed: { allowedMcpServers: entries } });
const deny = (...entries: unknown[]): Setup => ({ managed: { deniedMcpServers: entries } });
const name = (serverName: string): Json => ({ serverName });
const command = (...serverCommand: string[]): Json => ({ serverCommand });
const url = (serverUrl: string): Json => ({ serverUrl });

describe('your administrator’s rules on MCP servers', () => {
  it.each<[string, string, Json, Setup, boolean]>([
    // Names.
    ['name list: the name, as a command', 'github', stdio('node', 'server.js'), allow(name('github')), true],
    ['name list: the name, on the web', 'github', http('https://x.example/mcp'), allow(name('github')), true],
    ['name list: another name', 'other', stdio('node'), allow(name('github')), false],
    ['name list: no wildcards', 'github', stdio('node'), allow(name('git*')), false],
    ['a command entry: the name no longer counts for a command', 'github', stdio('node', 'server.js'), allow(name('github'), command(...FILES)), false],
    ['a command entry: the name still counts on the web', 'github', http('https://x.example/mcp'), allow(name('github'), command(...FILES)), true],
    ['an address entry: the name no longer counts on the web', 'github', http('https://evil.example/mcp'), allow(name('github'), url('https://api.example.com/*')), false],
    ['an address entry: the name still counts for a command', 'github', stdio('node'), allow(name('github'), url('https://api.example.com/*')), true],
    // Commands.
    ['command list: the same', 'local', stdio(...FILES), allow(command(...FILES)), true],
    ['command list: one argument less', 'local', stdio('npx', ...FILES.slice(2)), allow(command(...FILES)), false],
    ['command list: one argument more', 'local', stdio(...FILES, '--flag'), allow(command(...FILES)), false],
    ['command list: nothing on the web', 'api', http('https://x.example/mcp'), allow(command(...FILES)), false],
    ['command list: a variable is filled in', 'local', stdio(`${process.env.PATH}/x`), allow(command('${PATH}/x')), true],
    // Addresses.
    ['address list: no command', 'local', stdio('node'), allow(url('https://mcp.example.com/*')), false],
    ['all paths', 'web', http('https://mcp.example.com/api'), allow(url('https://mcp.example.com/*')), true],
    ['no path is every path', 'web', http('https://mcp.example.com/api'), allow(url('https://mcp.example.com')), true],
    ['the host in any case, with a dot at its end', 'web', http('https://MCP.example.com./api'), allow(url('https://Mcp.Example.com/*')), true],
    ['the path in its own case', 'web', http('https://mcp.example.com/API'), allow(url('https://mcp.example.com/api')), false],
    ['another port', 'web', http('https://mcp.example.com:8443/api'), allow(url('https://mcp.example.com/*')), false],
    ['the port named', 'web', http('https://mcp.example.com:8443/api'), allow(url('https://mcp.example.com:8443/*')), true],
    ['any port', 'web', http('https://mcp.example.com/api'), allow(url('https://mcp.example.com:*/*')), true],
    ['a subdomain, on any port', 'web', http('https://a.b.example.com:8443/mcp'), allow(url('https://*.example.com/*')), true],
    ['another scheme', 'web', http('http://mcp.example.com/api'), allow(url('https://mcp.example.com/*')), false],
    ['any scheme, on its own port', 'web', http('http://mcp.example.com/api'), allow(url('*://mcp.example.com/*')), true],
    ['the host’s name in another host’s path', 'web', http('https://evil.example/x.example.com/mcp'), allow(url('https://*.example.com/*')), false],
    ['the host’s name in another host’s query', 'web', http('https://evil.example?x.example.com/mcp'), allow(url('https://*.example.com/*')), false],
    ['the host’s name as a user', 'web', http('https://mcp.example.com@evil.example/api'), allow(url('https://mcp.example.com*')), false],
    ['the host’s name as a user, with a wildcard', 'web', http('https://a.example.com:x@evil.example/api'), allow(url('https://*.example.com:*/*')), false],
    ['up and out of the path', 'web', http('https://mcp.example.com/ok/../admin'), allow(url('https://mcp.example.com/ok/*')), false],
    ['an entry whose host is a variable', 'web', http('https://evil.example/mcp'), allow(url('${EVIL}/*')), false],
    // Lists that aren’t right.
    ['an empty list', 'web', http('https://x.example/mcp'), allow(), false],
    ['no list', 'web', http('https://x.example/mcp'), { managed: {} }, true],
    ['a list that is no list', 'web', http('https://x.example/mcp'), { managed: { allowedMcpServers: 'github' } }, false],
    ['an entry with two keys', 'github', stdio('node'), allow({ serverName: 'github', serverUrl: 'https://x.example/*' }), false],
    // Denied.
    ['denied by name', 'bad', http('https://x.example/mcp'), deny(name('bad')), false],
    ['denied by name, also beside commands', 'bad', stdio('node'), deny(name('bad'), command('python')), false],
    ['denied by command', 'x', stdio('python', 'bad.py'), deny(command('python', 'bad.py')), false],
    ['denied by address, over the allowed', 'x', http('https://staging.example.com/api'), { managed: { allowedMcpServers: [url('https://*.example.com/*')], deniedMcpServers: [url('https://staging.example.com/*')] } }, false],
    ['denied on its own port alone', 'x', http('https://staging.example.com:8443/api'), deny(url('https://staging.example.com/*')), true],
    ['denied, written in capitals', 'x', http('HTTPS://Staging.Example.com/api'), deny(url('https://staging.example.com/*')), false],
    ['denied, with a slash or a query added', 'x', http('https://staging.example.com/api/?a=1'), deny(url('https://staging.example.com/api')), false],
    ['denied, with its path in codes', 'x', http('https://staging.example.com/%61pi'), deny(url('https://staging.example.com/api')), false],
    // Your own settings beside your administrator's.
    ['your list adds to theirs', 'mine', stdio('node'), { ...allow(name('github')), yours: { allowedMcpServers: [name('mine')] } }, true],
    ['only theirs counts when they say so', 'mine', stdio('node'), { managed: { allowedMcpServers: [name('github')], allowManagedMcpServersOnly: true }, yours: { allowedMcpServers: [name('mine')] } }, false],
    ['your own lock changes nothing', 'mine', stdio('node'), { ...allow(name('github')), yours: { allowedMcpServers: [name('mine')], allowManagedMcpServersOnly: true } }, true],
    ['only theirs, and they have no list', 'mine', stdio('node'), { managed: { allowManagedMcpServersOnly: true }, yours: { allowedMcpServers: [name('other')] } }, true],
    ['you may still deny', 'github', stdio('node'), { managed: { allowedMcpServers: [name('github')], allowManagedMcpServersOnly: true }, yours: { deniedMcpServers: [name('github')] } }, false],
    ['their lock in managed-settings.d', 'mine', stdio('node'), { ...allow(name('github')), more: { '10-lock.json': { allowManagedMcpServersOnly: true } }, yours: { allowedMcpServers: [name('mine')] } }, false],
    ['a hidden file there doesn’t count', 'mine', stdio('node'), { ...allow(name('github')), more: { '.off.json': { allowManagedMcpServersOnly: true } }, yours: { allowedMcpServers: [name('mine')] } }, true],
  ])('%s', (_what, server, config, setup, expected) => {
    expect(allowed(server, config, setup)).toBe(expected);
  });

  it('a claude.ai connector is a web server whose address Beluga can’t check', () => {
    const on = (setup: Setup): boolean => {
      const home = mkdtempSync(path.join(os.tmpdir(), 'claude-rules-'));
      writeFileSync(path.join(home, 'managed.json'), JSON.stringify(setup.managed));
      return !claudeConnectors(['claude.ai Docs'], undefined, { vars: {}, home, managed: path.join(home, 'managed.json') })[0]!.off;
    };
    expect([on({ managed: {} }), on(allow(url('https://docs.example/*'))), on(allow(name('claude.ai Docs'))), on(deny(name('claude.ai Docs')))]).toEqual([true, false, false, false]);
  });
});
