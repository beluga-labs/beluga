import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { belugaHome } from '../../core/home.js';

/**
 * The download behind ranking by meaning: semantic tool search (beluga_find) and the capability search share this one
 * copy (both in Settings › Experimental). Ratel (@ratel-ai/sdk) is not in Beluga's install: turning one of them on
 * fetches the pinned packages below from npm (about 5 MB) and the bge-small embedding
 * model from Hugging Face (about 134 MB) into ~/.beluga/tool-search. Each package is checked against its npm sha512
 * and each model file against its sha256, both written here, before anything is unpacked or kept. Nothing runs npm
 * and no install script runs: a package is only unpacked with tar. What was unpacked is hashed into a list, and a
 * load checks it again, so a file changed on disk after the fetch refuses to load. Turning both off deletes the folder.
 */

export const SEMANTIC_VERSION = '0.17.0';

export interface Pin {
  readonly name: string;
  readonly version: string;
  /** npm's integrity of the tarball. */
  readonly integrity: string;
  /** The tarball's size in bytes: a bigger download stops there. */
  readonly size: number;
}

export interface ModelFile {
  /** Its path in the model's folder. */
  readonly path: string;
  readonly size: number;
  readonly sha256: string;
}

export interface ModelPin {
  /** The model's folder under models/. */
  readonly name: string;
  readonly url: (file: string) => string;
  readonly files: readonly ModelFile[];
}

/** How far the fetch is, in bytes. */
export interface FetchProgress {
  readonly done: number;
  readonly total: number;
}

export interface FetchOptions {
  readonly home?: string;
  readonly pins?: readonly Pin[];
  readonly model?: ModelPin;
  readonly fetchTo?: (url: string, to: string, max: number, onBytes: (bytes: number) => void, signal?: AbortSignal) => Promise<void>;
  readonly onProgress?: (progress: FetchProgress) => void;
  /** Stops a download that goes on. */
  readonly signal?: AbortSignal;
}

/** What Ratel's catalog loads (its dist/catalog.js, dist/embedding-artifact.js and what they import), and nothing more: no MCP client, no CLI. */
const COMMON: readonly Pin[] = [
  { name: '@ratel-ai/sdk', version: SEMANTIC_VERSION, integrity: 'sha512-n/hgRjkEeeHZT3FcDaIUcJeHDj+gN4z3SrGWkp918T2NbPUDitHFkLO/UNGyhnW24a2KiS+B+VPJrSEUB6ERAQ==', size: 450_088 },
  { name: '@ratel-ai/telemetry', version: '0.6.0', integrity: 'sha512-zbn8fCqDHjVTp2jxGiswS6X182xpQG4IcMzcLD4um3G6U778NDqR6IH6SSBWlrWVaEQC6Xa/ySh9FxPeVMUiog==', size: 21_134 },
  { name: '@opentelemetry/api', version: '1.9.1', integrity: 'sha512-gLyJlPHPZYdAk1JENA9LeHejZe1Ti77/pTeFm/nMXmQH/HFZlcS/O2XJB+L8fkbrNSqhdtlvjBVjxwUYanNH5Q==', size: 116_186 },
  { name: '@opentelemetry/api-logs', version: '0.220.0', integrity: 'sha512-CmVa4ImJ+ynfrPMNaAXHET6Bhb44SwzmfyVJFq9ni2jgXJR/l7C6gfVFddNmHP+ZOkP9cf4f9DBe68qVLTHc9w==', size: 19_988 },
  { name: 'canonicalize', version: '4.0.0', integrity: 'sha512-FEdXzwWs+N3rZqEqpqleiY9M1A6IAf9oo1zHFABnLW9FcJ/jzsu+G/Ks3Hq3FglmPKe80GeGBw8ZXLEnwPB0vQ==', size: 6_205 },
];

/** Ratel's native addon, one per platform it builds for (no Linux musl, no Windows on Arm). */
const ADDONS: Readonly<Record<string, Pin>> = {
  'darwin-arm64': { name: '@ratel-ai/sdk-darwin-arm64', version: SEMANTIC_VERSION, integrity: 'sha512-aRVMJnyxgCizlw96tkMFpEWtexdV2oA4TEznmDR48VlbBDBvHEoggQ69xakiBRxbuAcZ1Pjt3eUXJtBwcpeKtg==', size: 3_906_328 },
  'darwin-x64': { name: '@ratel-ai/sdk-darwin-x64', version: SEMANTIC_VERSION, integrity: 'sha512-Omjgq/fCgdQ6lo3fhXw2uHalI5T3dULL1BlYjaysjzaJPNACuFiFdn7DwrxbFWtA91m4Vmg13Bb8YWWrUqFqWw==', size: 4_190_803 },
  'linux-arm64-gnu': { name: '@ratel-ai/sdk-linux-arm64-gnu', version: SEMANTIC_VERSION, integrity: 'sha512-eaXeXSxfe/oFpDrMAXRcUibo9g7cdi1bKi4RW3e18CsvAz/+3MKnYqj+9qRHtm6jLHNSNmawqzCC3yjADCFMyw==', size: 4_186_061 },
  'linux-x64-gnu': { name: '@ratel-ai/sdk-linux-x64-gnu', version: SEMANTIC_VERSION, integrity: 'sha512-tQNrBTTf5wAU/CIFcVfpEwM8ZpNA5N97j1RllBY6mrO8tqXspMCe7fCJPQtm2x9To+N8lv5GQDPBKiO5i7pabw==', size: 4_422_588 },
  'win32-x64': { name: '@ratel-ai/sdk-win32-x64-msvc', version: SEMANTIC_VERSION, integrity: 'sha512-5+UYOsE3io9CgRaUHYzYwVutMgY0yrHkSjsoV71EOSFXGH253Te0Dvsb7Dx3sDPdQP4/xjTJxRc4QPxfRmMvpw==', size: 4_400_711 },
};

const BGE_REVISION = '5c38ec7c405ec4b44b94cc5a9bb96e735b38267a';

/**
 * BAAI/bge-small-en-v1.5 at a fixed revision (BLG-358 spike): Ratel's default model, loaded from this folder so
 * nothing goes to the Hugging Face cache. Its query prefix gives the same scores as Ratel's own default.
 */
export const BGE_SMALL: ModelPin & { readonly id: string; readonly revision: string; readonly queryPrefix: string } = {
  id: 'BAAI/bge-small-en-v1.5',
  revision: BGE_REVISION,
  name: 'bge-small-en-v1.5',
  queryPrefix: 'Represent this sentence for searching relevant passages: ',
  url: (file) => `https://huggingface.co/BAAI/bge-small-en-v1.5/resolve/${BGE_REVISION}/${file}`,
  files: [
    { path: 'config.json', size: 743, sha256: '094f8e891b932f2000c92cfc663bac4c62069f5d8af5b5278c4306aef3084750' },
    { path: 'tokenizer.json', size: 711_396, sha256: 'd241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66' },
    { path: '1_Pooling/config.json', size: 190, sha256: 'd1caf60c96f5fba2157c0c26b76d80818fad6cf0b8eb5e73ec372ff9818eba5c' },
    { path: 'model.safetensors', size: 133_466_304, sha256: '3c9f31665447c8911517620762200d2245a2518d6e7208acc78cd9db317e21ad' },
  ],
};

const MANIFEST = 'files.json';
/** What never loads: types, source maps and docs (as scripts/build-sidecar.mjs strips them). Fewer files to check at each load. */
const NOT_LOADED = /\.(d\.[cm]?ts|[cm]?ts|map|md|markdown)$/i;
const READY = 'ready';

export interface RatelCatalog {
  register(tools: readonly object[]): Promise<void>;
  searchAsync(query: string, topK: number, origin?: 'direct', method?: 'semantic' | 'hybrid'): Promise<ReadonlyArray<{ toolId: string }>>;
  /** Ratel's adaptive ranking: rank with what `graph` learned, and learn into it. */
  experimentalEnableAdaptiveRanking(graph: object): void;
  /** These tools were used for this query. */
  experimentalRecordBaselineTurn(turn: { readonly query: string; readonly invoked: readonly string[] }): void;
}

/** What a load gives: Ratel's catalog, its embedding-file builder and the merge of two such files, from the fetched copy only. */
export interface RatelModules {
  readonly ToolCatalog: new (options: object) => RatelCatalog;
  readonly experimentalBuildEmbeddingArtifact: (options: { output: string; embedding?: object; tools: readonly object[] }) => Promise<void>;
  readonly mergeEmbeddingArtifacts: (parts: readonly Buffer[]) => Buffer;
  /** What adaptive ranking learned, in memory. */
  readonly IntentGraph: new () => object;
  /** Aborted once the copy these came from is removed. */
  readonly removed?: AbortSignal;
}

export const semanticDir = (home = belugaHome()): string => path.join(home, 'tool-search');
export const modelDir = (home = belugaHome(), model: Pick<ModelPin, 'name'> = BGE_SMALL): string => path.join(semanticDir(home), 'models', model.name);

/**
 * Fetches, checks and unpacks Ratel once into ~/.beluga/tool-search/<version>/node_modules (node finds each package
 * there by name), and the model into ~/.beluga/tool-search/models/<name>. Returns the version's folder. A mismatch
 * throws and keeps nothing. Other versions are removed.
 */
export async function fetchSemantic(opts: FetchOptions = {}): Promise<string> {
  const dir = semanticDir(opts.home);
  const root = path.join(dir, SEMANTIC_VERSION);
  const pins = opts.pins ?? pinsHere();
  const model = opts.model ?? BGE_SMALL;
  const models = path.join(dir, 'models', model.name);
  const fetchTo = opts.fetchTo ?? download;
  const total = pins.reduce((n, p) => n + p.size, 0) + model.files.reduce((n, f) => n + f.size, 0);
  let done = 0;
  const report = (): void => opts.onProgress?.({ done, total });
  // Each file moves the bar as its bytes come, and lands exactly on its size once checked.
  const fetchFile = async (url: string, to: string, size: number): Promise<void> => {
    const from = done;
    await fetchTo(url, to, size, (bytes) => {
      done = Math.min(from + size, done + bytes);
      report();
    }, opts.signal);
    done = from;
  };
  const step = (bytes: number): void => {
    done += bytes;
    report();
  };
  if (!existsSync(path.join(root, READY))) {
    const part = `${root}.part`;
    await rm(part, { recursive: true, force: true });
    try {
      for (const pin of pins) {
        const into = path.join(part, 'node_modules', pin.name);
        mkdirSync(into, { recursive: true });
        const tgz = `${into}.tgz`;
        await fetchFile(tarballUrl(pin), tgz, pin.size);
        await notBigger(tgz, pin.size, pin.name);
        if ((await hashOf(tgz, 'sha512', 'base64')) !== pin.integrity.replace(/^sha512-/, '')) throw new Error(`${pin.name} ${pin.version} did not match the sha512 this Beluga expects`);
        // Unpacked only: npm never runs, so no install script does either.
        await promisify(execFile)('tar', ['-xzf', tgz, '-C', into, '--strip-components=1']);
        await rm(tgz, { force: true });
        step(pin.size);
      }
      await stripUnloaded(path.join(part, 'node_modules'));
      await writeFile(path.join(part, MANIFEST), JSON.stringify(await hashTree(path.join(part, 'node_modules'))));
      await writeFile(path.join(part, READY), `${SEMANTIC_VERSION}\n`);
      await rm(root, { recursive: true, force: true });
      await rename(part, root);
    } finally {
      await rm(part, { recursive: true, force: true });
    }
  } else step(pins.reduce((n, p) => n + p.size, 0));
  if (!existsSync(path.join(models, READY))) {
    const part = `${models}.part`;
    await rm(part, { recursive: true, force: true });
    mkdirSync(part, { recursive: true });
    try {
      for (const file of model.files) {
        const to = path.join(part, file.path);
        mkdirSync(path.dirname(to), { recursive: true });
        await fetchFile(model.url(file.path), to, file.size);
        await notBigger(to, file.size, file.path);
        if ((await hashOf(to, 'sha256', 'hex')) !== file.sha256) throw new Error(`${model.name} ${file.path} did not match the sha256 this Beluga expects`);
        step(file.size);
      }
      await writeFile(path.join(part, READY), `${model.files.map((f) => `${f.sha256}  ${f.path}`).join('\n')}\n`);
      await rm(models, { recursive: true, force: true });
      await rename(part, models);
    } finally {
      await rm(part, { recursive: true, force: true });
    }
  } else step(model.files.reduce((n, f) => n + f.size, 0));
  for (const old of readdirSync(dir)) if (old !== SEMANTIC_VERSION && old !== 'models' && !old.startsWith('tools-')) await rm(path.join(dir, old), { recursive: true, force: true });
  return root;
}

/**
 * Before a load: every unpacked file is still what was checked at the fetch, and no file was added, and each model
 * file has its size. Throws when anything changed on disk, and deletes that part.
 */
export async function checkSemantic(root: string, opts: Pick<FetchOptions, 'home' | 'model'> = {}): Promise<void> {
  const want = await readFile(path.join(root, MANIFEST), 'utf8').then((text) => JSON.parse(text) as Record<string, string>).catch((): Record<string, string> => ({ [MANIFEST]: '' }));
  const have = await hashTree(path.join(root, 'node_modules'));
  const changed = [...new Set([...Object.keys(want), ...Object.keys(have)])].filter((file) => want[file] !== have[file]);
  if (changed.length) throw await damaged(root, `Semantic tool search's packages changed on disk (${changed.slice(0, 3).join(', ')})`);
  const model = opts.model ?? BGE_SMALL;
  const models = path.join(semanticDir(opts.home), 'models', model.name);
  for (const file of model.files) {
    const size = await stat(path.join(models, file.path)).then((s) => s.size, () => -1);
    if (size !== file.size) throw await damaged(models, `Semantic tool search's model changed on disk (${file.path})`);
  }
}

/** Deleted, so the next try fetches it again: turning one feature off keeps the files while the other uses them. */
async function damaged(dir: string, what: string): Promise<Error> {
  const gone = await rm(dir, { recursive: true, force: true }).then(() => true, () => false);
  return new Error(gone ? `${what}, so Beluga deleted it: turn it off and on to fetch it again` : `${what}: delete ${dir}, then turn it off and on to fetch it again`);
}

/**
 * Fetches when needed, checks what is on disk, then loads dist/catalog.js, dist/embedding-artifact.js and the addon by
 * their path (not by package name, so nothing in Beluga's own install is involved). One at a time: the second caller
 * finds what the first one fetched.
 */
export function loadSemantic(opts: FetchOptions = {}): Promise<RatelModules> {
  return inTurn(opts.home, async (signal) => {
    const root = await fetchSemantic({ ...opts, signal });
    await checkSemantic(root, opts);
    const sdk = path.join(root, 'node_modules', '@ratel-ai', 'sdk');
    const load = async <K extends keyof RatelModules>(file: string): Promise<Pick<RatelModules, K>> => (await import(pathToFileURL(path.join(sdk, file)).href)) as Pick<RatelModules, K>;
    const { ToolCatalog } = await load<'ToolCatalog'>('dist/catalog.js');
    const { experimentalBuildEmbeddingArtifact } = await load<'experimentalBuildEmbeddingArtifact'>('dist/embedding-artifact.js');
    const { mergeEmbeddingArtifacts, IntentGraph } = await load<'mergeEmbeddingArtifacts' | 'IntentGraph'>('native/index.cjs');
    return { IntentGraph, ToolCatalog, experimentalBuildEmbeddingArtifact, mergeEmbeddingArtifacts, removed: signal };
  });
}

/** Turn off: the packages, the model and the embedding file go. What still goes on there stops first. */
export function removeSemantic(home?: string): Promise<void> {
  const dir = semanticDir(home);
  const before = turns.get(dir);
  before?.stop.abort(new Error('It was turned off.'));
  turns.set(dir, { stop: new AbortController(), last: before?.last ?? Promise.resolve() });
  return inTurn(home, () => rm(dir, { recursive: true, force: true }));
}

/** The work on each folder: two features use it, and neither may find it half written or half deleted. */
const turns = new Map<string, { readonly stop: AbortController; last: Promise<unknown> }>();

/** Runs work on the folder after what goes on there. `signal` stops when the folder is removed. */
export function inTurn<T>(home: string | undefined, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const dir = semanticDir(home);
  const now = turns.get(dir) ?? { stop: new AbortController(), last: Promise.resolve() };
  turns.set(dir, now);
  const done = now.last.then(() => {
    now.stop.signal.throwIfAborted();
    return work(now.stop.signal);
  });
  now.last = done.catch(() => undefined);
  return done;
}

/** The addon for this computer, or none where Ratel has no build. */
export function addonFor(platform: string = process.platform, arch: string = process.arch, glibc: boolean = linuxHasGlibc()): Pin | undefined {
  if (platform === 'linux') return glibc ? ADDONS[`linux-${arch}-gnu`] : undefined;
  return ADDONS[`${platform}-${arch}`];
}

/** The pins this computer needs: everything to load Ratel's catalog here. */
export function pinsHere(addon: Pin | undefined = addonFor()): readonly Pin[] {
  if (!addon) throw new Error(`Semantic tool search has no build for ${process.platform} ${process.arch}`);
  return [...COMMON, addon];
}

function linuxHasGlibc(): boolean {
  if (process.platform !== 'linux') return false;
  const header = (process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined)?.header;
  return Boolean(header?.glibcVersionRuntime);
}

const tarballUrl = (pin: Pin): string => `https://registry.npmjs.org/${pin.name}/-/${pin.name.split('/').pop()}-${pin.version}.tgz`;

/** Downloads to a 0600 file, and stops past `max` bytes: a pin's size is known. */
async function download(url: string, to: string, max: number, onBytes: (bytes: number) => void, signal?: AbortSignal): Promise<void> {
  const res = await fetch(url, { redirect: 'follow', ...(signal ? { signal } : {}) });
  if (!res.ok || !res.body) throw new Error(`could not download ${url} (${res.status})`);
  let seen = 0;
  const cap = new Transform({
    transform(chunk: Buffer, _enc, next) {
      seen += chunk.length;
      onBytes(chunk.length);
      next(seen > max ? new Error(`${url} is bigger than this Beluga expects`) : null, chunk);
    },
  });
  await pipeline(Readable.fromWeb(res.body as never), cap, createWriteStream(to, { mode: 0o600 }));
}

async function notBigger(file: string, max: number, what: string): Promise<void> {
  if ((await stat(file)).size > max) throw new Error(`${what} is bigger than this Beluga expects`);
}

async function hashOf(file: string, algorithm: 'sha512' | 'sha256', encoding: 'base64' | 'hex'): Promise<string> {
  const hash = createHash(algorithm);
  await pipeline(createReadStream(file), hash);
  return hash.digest(encoding);
}

async function stripUnloaded(dir: string): Promise<void> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await stripUnloaded(full);
    else if (NOT_LOADED.test(entry.name)) await rm(full, { force: true });
  }
}

/** sha256 of every file under a folder, by its path from there. The files are small (about 280, 10 MB): read whole. */
async function hashTree(top: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const walk = async (dir: string): Promise<void> => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else out[path.relative(top, full).split(path.sep).join('/')] = createHash('sha256').update(await readFile(full)).digest('hex');
    }
  };
  if (existsSync(top)) await walk(top);
  return out;
}
