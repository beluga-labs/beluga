import type { ChildProcess } from 'node:child_process';
import { ReadBuffer, serializeMessage } from '@modelcontextprotocol/sdk/shared/stdio.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { JSONRPCMessage } from '@modelcontextprotocol/sdk/types.js';
import spawn from 'cross-spawn';
import { killTree, ownGroup } from '../../core/process-tree.js';
import { endFamily, familyNow, familyOf, kill } from './process-family.js';

/**
 * An MCP server's process. The SDK's own transport ends only the process it started, and most
 * servers are `npx …`, whose real server is a child of that: this one ends the whole tree.
 */

export interface StdioStart {
  readonly command: string;
  readonly args: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly cwd: string;
}

/** How long a server gets to end by itself once its input is closed. */
const END_MS = 2_000;
/** Its output may still be read this long after it ended. */
const DRAIN_MS = 300;
const STDERR_KEEP = 4_096;
/** One message at most (an image comes as base64). */
const MESSAGE_MAX = 64 * 1024 * 1024;

export class StdioTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  private child?: ChildProcess;
  private readonly buffer = new ReadBuffer({ maxBufferSize: MESSAGE_MAX });
  private ended = false;
  private said = '';

  constructor(private readonly how: StdioStart) {}

  /** The last line it wrote on stderr: why it ended, most often. */
  get lastWords(): string | undefined {
    return this.said.trim().split(/\r?\n/).at(-1)?.trim() || undefined;
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const child = spawn(this.how.command, [...this.how.args], { cwd: this.how.cwd, env: { ...this.how.env }, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: ownGroup() });
      this.child = child;
      child.once('spawn', resolve);
      child.once('error', (err) => {
        reject(err);
        this.end();
      });
      child.once('exit', () => {
        // What it started goes with it, while the group is still its own.
        killTree(child);
        setTimeout(() => this.end(), DRAIN_MS).unref();
      });
      child.once('close', () => this.end());
      child.stdin?.on('error', (err) => this.onerror?.(err));
      child.stdout?.on('data', (chunk: Buffer) => this.read(chunk));
      child.stderr?.on('data', (chunk: Buffer) => (this.said = `${this.said}${chunk.toString('utf8')}`.slice(-STDERR_KEEP)));
    });
  }

  send(message: JSONRPCMessage): Promise<void> {
    const stdin = this.child?.stdin;
    if (!stdin || this.ended) return Promise.reject(new Error('Not connected'));
    return new Promise((resolve, reject) => stdin.write(serializeMessage(message), (err) => (err ? reject(err) : resolve())));
  }

  async close(): Promise<void> {
    const child = this.child;
    if (!child || this.ended) return;
    // Windows finds a tree only from its living root, so the server gets no time alone there.
    if (process.platform !== 'win32') {
      // What it started by itself is found only while it runs.
      const family = child.pid ? await familyOf(child.pid) : [];
      const gone = child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise<void>((resolve) => child.once('exit', () => resolve()));
      child.stdin?.end();
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([gone, new Promise<void>((resolve) => (timer = setTimeout(resolve, END_MS)))]);
      clearTimeout(timer);
      if (child.exitCode !== null || child.signalCode !== null) await endFamily(family);
    }
    this.kill();
  }

  /** End it and everything it started, now. */
  kill(): void {
    if (this.child && !this.ended) {
      const family = this.child.pid ? familyNow(this.child.pid) : [];
      killTree(this.child);
      kill(family);
    }
    this.end();
  }

  private end(): void {
    if (this.ended) return;
    this.ended = true;
    this.buffer.clear();
    this.onclose?.();
  }

  private read(chunk: Buffer): void {
    if (this.ended) return;
    try {
      this.buffer.append(chunk);
    } catch (err) {
      // More than the SDK keeps with no line end: no MCP server talks like this.
      this.onerror?.(err as Error);
      this.kill();
      return;
    }
    for (;;) {
      try {
        const message = this.buffer.readMessage();
        if (message === null) return;
        this.onmessage?.(message);
      } catch (err) {
        // A line that isn't a message (a server that logs on stdout): the next one may be.
        this.onerror?.(err as Error);
      }
    }
  }
}
