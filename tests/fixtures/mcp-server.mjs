// A small MCP server over stdio for tests. Its arguments say how it misbehaves:
//   --child <file>  starts a process of its own that outlives it, and writes both pids to <file>
//   --hang          never answers
//   --crash         ends at once, saying why on stderr
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const has = (flag) => process.argv.includes(flag);
const after = (flag) => process.argv[process.argv.indexOf(flag) + 1];

if (has('--child')) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  writeFileSync(after('--child'), JSON.stringify([process.pid, child.pid]));
}
if (has('--crash')) {
  console.error(`Cannot start: bad key ${process.env.API_KEY ?? ''}`);
  process.exit(3);
}
if (has('--hang')) setInterval(() => {}, 1_000);
else {
  const server = new McpServer({ name: 'fixture', version: '1' }, { instructions: 'Say echo first.' });
  const text = (value) => ({ content: [{ type: 'text', text: value }] });
  server.registerTool('echo', { description: 'Says it back', inputSchema: { say: z.string() }, annotations: { readOnlyHint: true } }, ({ say }) => text(say));
  server.registerTool('where', { description: 'Its folder and one variable' }, () => text(JSON.stringify({ cwd: process.cwd(), key: process.env.API_KEY ?? null, other: process.env.OTHER ?? null })));
  server.registerTool('fail', { description: 'Fails' }, () => ({ ...text('It failed.'), isError: true }));
  server.registerTool('stall', { description: 'Never answers' }, () => new Promise(() => {}));
  server.registerTool('die', { description: 'Ends the server' }, () => process.exit(1));
  server.registerTool('grow', { description: 'Adds a tool' }, () => {
    server.registerTool('late', { description: 'Came later' }, () => text('late'));
    return text('grown');
  });
  await server.connect(new StdioServerTransport());
}
