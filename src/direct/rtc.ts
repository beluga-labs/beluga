import type { DataChannel, PeerConnection } from 'node-datachannel';
import type { Pipe } from './line.js';

/** WebRTC on this computer (libdatachannel, no browser): answers one offer, and gives the data channel the page opened. */

/** As in calls (packages/mac/src/call/ice.ts): only to learn one's own outside address. */
export const STUN = ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'] as const;
/** Addresses found within this go with the answer; the rest follow. */
const GATHER_MS = 350;
/** Never connected by then: given up. */
const CONNECT_MS = 25_000;

export interface Answering {
  /** This computer's answer, with the addresses found at once. */
  readonly sdp: string;
  more(cands: readonly { readonly c: string; readonly m: string }[]): void;
  close(): void;
}

/** Loaded when first needed: a computer where it can't be still has the way around. */
const library = (): Promise<typeof import('node-datachannel')> => import('node-datachannel');

export async function answerOffer(
  sdp: string,
  on: { readonly open: (pipe: Pipe) => void; readonly late: (cands: { c: string; m: string }[]) => void; readonly failed: () => void },
  ice: readonly string[] = STUN,
): Promise<Answering> {
  const { PeerConnection: Peer } = await library();
  const pc: PeerConnection = new Peer('beluga', { iceServers: [...ice], maxMessageSize: 256 * 1024 });
  let closed = false;
  let opened = false;
  const close = (): void => {
    if (closed) return;
    closed = true;
    clearTimeout(never);
    pc.close();
  };
  const fail = (): void => {
    if (closed) return;
    close();
    if (!opened) on.failed();
  };
  const never = setTimeout(() => void (opened || fail()), CONNECT_MS);
  never.unref();
  pc.onStateChange((state) => void ((state === 'failed' || state === 'closed') && fail()));
  pc.onDataChannel((dc) => {
    if (opened) return dc.close();
    opened = true;
    clearTimeout(never);
    on.open(pipeOf(dc, close));
  });

  const answer = new Promise<string>((resolve) => pc.onLocalDescription((text, type) => void (type === 'answer' && resolve(text))));
  let sent = false;
  const found: { c: string; m: string }[] = [];
  const gathered = new Promise<void>((resolve) => pc.onGatheringStateChange((s) => void (s === 'complete' && resolve())));
  pc.onLocalCandidate((c, m) => void (sent ? on.late([{ c, m }]) : found.push({ c, m })));
  try {
    pc.setRemoteDescription(sdp, 'offer' as never);
  } catch (err) {
    close();
    throw err;
  }
  const mine = await answer;
  await Promise.race([gathered, new Promise((r) => setTimeout(r, GATHER_MS))]);
  sent = true;
  const lines = found.map(({ c }) => (c.startsWith('a=') ? c : `a=${c}`)).filter((l) => !mine.includes(l.slice(2)));
  return {
    sdp: lines.length ? `${mine.trimEnd()}\r\n${lines.join('\r\n')}\r\n` : mine,
    more: (cands) => {
      for (const { c, m } of cands) {
        try {
          if (!closed) pc.addRemoteCandidate(c, m);
        } catch {
          // Not an address it can use.
        }
      }
    },
    close,
  };
}

function pipeOf(dc: DataChannel, close: () => void): Pipe {
  return {
    send: (data) => {
      try {
        if (!dc.isOpen()) return;
        if (typeof data === 'string') dc.sendMessage(data);
        else dc.sendMessageBinary(data);
      } catch {
        close();
      }
    },
    close: () => (dc.close(), close()),
    onMessage: (hear) => dc.onMessage((m) => hear(typeof m === 'string' ? m : Buffer.from(m as ArrayBuffer))),
    onClose: (hear) => dc.onClosed(hear),
    get waiting() {
      return dc.isOpen() ? dc.bufferedAmount() : 0;
    },
  };
}
