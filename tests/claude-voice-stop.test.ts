import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, vi } from 'vitest';

/** A program that draws what Claude Code draws: Space records, Space again writes the words, submits them and runs the hook. */
const FAKE = `#!${process.execPath}
const { spawn } = require('node:child_process');
const args = process.argv.slice(2);
if (args[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, authMethod: 'claude.ai' })); process.exit(0); }
if (args[0] === '--version') { console.log('2.1.358 (Claude Code)'); process.exit(0); }
const settings = JSON.parse(args[args.indexOf('--settings') + 1]);
const hook = settings.hooks.UserPromptSubmit[0].hooks[0];
// What it does comes as its language: how long the hook takes, 'never', or 'silent'.
const does = settings.language;
const said = does === 'silent' ? '' : 'Yarın sabah toplantı var';
const draw = (words, under) => process.stdout.write('\\x1b[2J\\x1b[H' + ['─'.repeat(60), '❯ ' + words, '─'.repeat(60), under].join('\\r\\n'));
let recording = false;
process.stdin.setRawMode(true);
process.stdin.on('data', () => {
  recording = !recording;
  if (recording) return draw('▁', '● REC · tap to send');
  draw(said, '');
  if (!said) return;
  setTimeout(() => {
    draw('', '');
    if (does === 'never') return;
    setTimeout(() => {
      const p = hook.args ? spawn(hook.command, hook.args) : spawn('/bin/sh', ['-c', hook.command]);
      p.stdin.end(JSON.stringify({ prompt: said + '.' }));
    }, Number(does));
  }, 100);
});
draw('', '');
`;

const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-voice-stop-'));
const fake = path.join(dir, 'claude');
writeFileSync(fake, FAKE);
chmodSync(fake, 0o755);
vi.mock('../src/agent/claude-code.js', async (real) => ({ ...(await real<object>()), claudeCodeCommand: () => fake }));
vi.mock('../src/agent/runtime/claude/terminal.js', async (real) => ({ ...(await real<object>()), trustFolder: () => undefined }));

async function dictate(does: string): Promise<{ text: string; ms: number }> {
  const { ClaudeVoice } = await import('../src/agent/claude-voice.js');
  const voice = new ClaudeVoice(() => dir);
  // Nothing opened for the next time.
  vi.spyOn(voice, 'warm').mockResolvedValue(undefined);
  const { id } = await voice.start(does);
  const began = Date.now();
  const { text } = await voice.stop(id);
  return { text, ms: Date.now() - began };
}

// The program is a script with a #! line.
describe.skipIf(process.platform === 'win32').concurrent('Claude’s words when you stop', () => {
  it('waits for them on a computer where the hook is slow to start', async ({ expect }) => {
    expect((await dictate('3200')).text).toBe('Yarın sabah toplantı var.');
  });

  it('takes them off the screen when the hook never brings them', async ({ expect }) => {
    expect((await dictate('never')).text).toBe('Yarın sabah toplantı var');
  });

  it('doesn’t wait that long when nothing was said', async ({ expect }) => {
    const { text, ms } = await dictate('silent');
    expect(text).toBe('');
    expect(ms).toBeLessThan(8_000);
  });
});

process.on('exit', () => rmSync(dir, { recursive: true, force: true }));
