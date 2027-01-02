import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type WebSocket from 'ws';
import type { MessageSocket, SocketBacklog } from '../net/transport.js';
import type { DeviceRecord } from './devices.js';
import type { DeviceCert } from './protocol.js';

/**
 * Companion in a browser (BLG-2004): a browser let in at the web port is a phone to the companion host for as long as
 * its page is open. Its session stands in for a phone's certificate (the web port checked it, and cuts the socket when
 * it's revoked or locks), so there is no second pairing; it's never kept among the paired phones, and it may do what a
 * paired phone may (coverage.ts), nothing else.
 */

/** Whose the record is, where a phone's certificate names your account: nobody signs for a browser. */
const BROWSER = 'browser';
export const isBrowserPhone = (cert: Pick<DeviceCert, 'owner'>): boolean => cert.owner === BROWSER;

/** The record of a browser's session: the same one each time, and no key anybody could dial with. */
export function browserPhone(who: { readonly session: string; readonly name: string; readonly os?: string }, now = Date.now()): DeviceRecord {
  const made = (what: string): string => createHash('sha256').update(`beluga-browser-phone\0${what}\0${who.session}`).digest('hex');
  return {
    cert: { v: 1, owner: BROWSER, ownerKey: '', device: made('device'), link: made('link'), box: made('box'), name: (who.name.trim() || 'A browser').slice(0, 64), platform: who.os === 'iPhone' || who.os === 'iPad' ? 'ios' : 'android', issuedAt: now, sig: '' },
    pairedAt: now,
  };
}

/** What a phone may send in one frame (host.ts's own limit). */
const MAX_IN = 8 * 1024 * 1024;
/** A page can't send a WebSocket ping: this one word, answered the same, says both ends are there. */
export const BEAT = 'beat';

/** The page's WebSocket as the host's link. */
export class BrowserSocket extends EventEmitter<{ open: []; message: [string]; close: [number]; error: [Error]; pong: []; ping: []; bytes: [number, Buffer] }> implements MessageSocket {
  constructor(private readonly ws: WebSocket) {
    super();
    ws.on('message', (data, binary) => {
      // It was signed out or locked and hasn't answered the close yet: what it still says counts for nothing.
      if (!this.isOpen) return;
      if (binary) return ws.close(1003, 'Only words here');
      const text = data.toString();
      if (text === BEAT) {
        this.send(BEAT);
        return void this.emit('ping');
      }
      if (text.length > MAX_IN) return ws.close(1009, 'Too big');
      this.emit('message', text);
    });
    ws.on('pong', () => this.emit('pong'));
    ws.on('close', (code) => this.emit('close', code));
    ws.on('error', (err) => this.emit('error', err));
  }

  get isOpen(): boolean {
    return this.ws.readyState === this.ws.OPEN;
  }
  send(data: string): void {
    if (this.isOpen) this.ws.send(data);
  }
  close(code?: number, reason?: string): void {
    this.ws.close(code, reason?.slice(0, 120));
  }
  terminate(): void {
    this.ws.terminate();
  }
  ping(): void {
    if (this.isOpen) this.ws.ping();
  }
  backlog(): SocketBacklog {
    return { bytes: this.ws.bufferedAmount };
  }
}
