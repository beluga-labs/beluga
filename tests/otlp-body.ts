import { gunzipSync } from 'node:zlib';

/** What an OTLP request to a stand-in fetch says, whether or not it went compressed (src/telemetry/exporter.ts). */

export const isGzip = (init: RequestInit): boolean => (init.headers as Record<string, string>)['content-encoding'] === 'gzip';
export const sentBytes = (init: RequestInit): Buffer => (isGzip(init) ? gunzipSync(init.body as Uint8Array) : Buffer.from(init.body as Uint8Array));
export const sentBody = (init: RequestInit): string => sentBytes(init).toString();
