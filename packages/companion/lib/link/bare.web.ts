import { type MacFrame, parseMacFrame, type PhoneFrame } from './protocol';
import type { DeviceSecret, LinkPhase, Pairing } from './rpc';
import { backToDoor, served } from './served.web';
import { Emitter, type PairInput, type PairStep, type PhaseInfo, type Transport } from './transport';

/**
 * The link in a browser (BLG-2004): no Bare there, so the same frames go over a WebSocket to the computer that served
 * the page (src/daemon/web-companion.ts), which its session lets in. Big ones come gzipped, as the whole Beluga's do.
 * Without a computer behind the page (the demo) there is no link.
 */

/** As on the phone: a word this often, answered the same, or the link is gone. */
const BEAT = 'beat';
const BEAT_EVERY_MS = 20_000;
const OPEN_WITHIN_MS = 12_000;
/** The computer's close codes: signed out or locked; removed; a version that can't talk. */
const SIGNED_OUT = 4401;
const REFUSED = [4002, 4010];

const canUnzip = typeof DecompressionStream !== 'undefined';
const unzip = (data: ArrayBuffer): Promise<string> => new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).text();

export class BareTransport implements Transport {
  readonly kind = 'bare' as const;
  private ws: WebSocket | undefined;
  private beat: ReturnType<typeof setInterval> | undefined;
  private heard = 0;
  private readonly heardNext = new Set<() => void>();
  private readonly frames = new Emitter<[MacFrame]>();
  private readonly phases = new Emitter<[LinkPhase, string?, PhaseInfo?]>();

  constructor(_creds: () => Promise<{ pairing: Pairing; secret: DeviceSecret } | undefined>, _word?: () => string) {}

  static available(): boolean {
    return served() !== undefined;
  }

  open(hello: PhoneFrame & { t: 'hello' }): void {
    if (!served()) return void setTimeout(() => this.phases.emit('unreachable', 'The real link runs on the phone only.'), 0);
    if (this.ws) return;
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/companion-link${canUnzip ? '?gz=1' : ''}`);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.phases.emit('dialing');
    let opened = false;
    const late = setTimeout(() => ws.close(), OPEN_WITHIN_MS);
    /** In the order they came: a zipped one takes a moment. */
    let line: Promise<void> = Promise.resolve();
    let waiting = 0;
    const inOrder = (work: () => void | Promise<void>): void => {
      waiting++;
      line = line
        .then(work)
        .catch(() => ws.close())
        .finally(() => void waiting--);
    };
    const hear = (text: string): void => {
      if (this.ws !== ws || text === BEAT) return;
      const frame = parseMacFrame(text);
      if (frame) this.frames.emit(frame);
    };
    ws.onopen = () => {
      clearTimeout(late);
      opened = true;
      ws.send(JSON.stringify(hello));
      this.heard = Date.now();
      this.beat = setInterval(() => {
        if (Date.now() - this.heard > BEAT_EVERY_MS * 3) return ws.close();
        ws.send(BEAT);
      }, BEAT_EVERY_MS);
      this.phases.emit('open');
    };
    ws.onmessage = ({ data }) => {
      this.heard = Date.now();
      for (const fn of [...this.heardNext]) fn();
      if (data instanceof ArrayBuffer) inOrder(async () => hear(await unzip(data)));
      else if (waiting) inOrder(() => hear(String(data)));
      else hear(String(data));
    };
    ws.onclose = (e) => {
      clearTimeout(late);
      inOrder(() => this.gone(ws, e.code, e.reason, opened));
    };
  }

  private gone(ws: WebSocket, code: number, reason: string, opened: boolean): void {
    // Another one took its place, or it was closed here (and said so).
    if (this.ws !== ws) return;
    this.drop();
    if (code === SIGNED_OUT) return backToDoor();
    if (REFUSED.includes(code)) return this.phases.emit('refused', reason || undefined, { code });
    if (opened) return this.phases.emit('closed', reason || undefined, { code });
    // Refused before it opened says no more than that: ask whether this browser is still let in.
    void fetch('/__beluga/endpoint', { cache: 'no-store', credentials: 'same-origin' }).then(
      (res) => (res.status === 401 ? backToDoor() : this.phases.emit('unreachable')),
      () => this.phases.emit('unreachable'),
    );
  }

  private drop(): void {
    clearInterval(this.beat);
    this.ws = undefined;
  }

  close(reason: string): void {
    const ws = this.ws;
    if (!ws) return;
    this.drop();
    ws.close(1000, reason.slice(0, 100));
    this.phases.emit('closed', reason);
  }

  probe(ms: number): Promise<boolean> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.resolve(false);
    return new Promise((resolve) => {
      const done = (ok: boolean): void => {
        clearTimeout(timer);
        this.heardNext.delete(yes);
        resolve(ok);
      };
      const yes = (): void => done(true);
      const timer = setTimeout(() => done(false), ms);
      this.heardNext.add(yes);
      ws.send(BEAT);
    });
  }

  send(frame: PhoneFrame): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(frame));
  }

  /** Videos and sounds come from the computer's own port (web-companion.ts), with this browser's session. */
  mediaBase(): Promise<string> {
    return served() ? Promise.resolve(`${location.origin}/companion/media`) : Promise.reject(new Error('Videos play in the phone app.'));
  }

  onFrame(listener: (frame: MacFrame) => void): () => void {
    return this.frames.on(listener);
  }
  onPhase(listener: (phase: LinkPhase, detail?: string, info?: PhaseInfo) => void): () => void {
    return this.phases.on(listener);
  }
  pair(_input: PairInput, onStep: (step: PairStep) => void): { cancel(): void } {
    onStep({ step: 'failed', reason: 'Pairing with a computer works in the phone app. Try the demo here.' });
    return { cancel: () => {} };
  }
  dispose(): void {
    const ws = this.ws;
    this.drop();
    ws?.close(1000);
    this.frames.clear();
    this.phases.clear();
  }
}
