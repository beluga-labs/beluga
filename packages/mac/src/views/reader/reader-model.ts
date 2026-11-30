import type { ViewerState } from '../../../../../src/core/store.js';
import { isImageFile, isMarkdownPath, isVideoFile } from '../../components/markdown/md-paths.js';

/**
 * The reader's small decisions, kept apart from its components so the panel and the Files view
 * can make them without loading the reader (it comes in its own chunk, the first time it's needed).
 */

export type ReaderMode = 'rendered' | 'source';

/** Markdown this big opens as source first (formatting it would hold the window up a moment). */
export const LARGE_MARKDOWN = 400 * 1024;

export const isMarkdownFile = (path: string): boolean => isMarkdownPath(path);

export const isPdfFile = (path: string): boolean => /\.pdf$/i.test(path);

/** A web page: shown as the page it draws (in a sandbox), or as its source. */
export const isHtmlFile = (path: string): boolean => /\.html?$/i.test(path);

/** Has a look of its own besides its source (Rendered ⇄ Source): Markdown, and web pages. */
export const hasRenderedLook = (path: string): boolean => isMarkdownFile(path) || isHtmlFile(path);

/**
 * How a web page is shown: in an iframe with every sandbox permission off. No scripts (the app's
 * own window runs Beluga's bridge to the Mac; a page's scripts get nowhere near it), no forms,
 * popups or navigating the window, and an origin of its own (nothing of the app's storage).
 * Styles and inline pictures draw; anything it would fetch from the web the window's policy keeps out.
 */
export const HTML_SANDBOX = '';

/** Shown as itself (a picture, pages, a video), never as text. */
export const isVisualFile = (path: string): boolean => isImageFile(path) || isPdfFile(path) || isVideoFile(path);

/**
 * The version of a picture, PDF or video the place showing it gives (Scratch: when it was last
 * written), if it gives one. A new one reads the file again.
 */
export const givenVersion = (version: unknown): string | number | undefined => (typeof version === 'string' || typeof version === 'number' ? version : undefined);

/** Still asking which version the file is: nothing is read meanwhile, so a copy kept from before isn't shown. */
export const WAITING = Symbol('waiting');

/**
 * Which version of a picture, PDF or video to read, where the place showing it gave none (full size,
 * the panel's Files): the file's own (its stat, `stamp`), so one rewritten under the same name is
 * read again whenever it's opened (a write Beluga sees while it's open asks the stat again). While
 * the stat is asked the first time: WAITING. When it can't be told (''): by when Beluga last saw
 * it written, as before.
 */
export const visualVersion = (given: string | number | undefined, stamp: string | undefined, written: number | undefined): string | number | undefined | typeof WAITING => {
  if (given !== undefined) return given;
  if (stamp === undefined) return WAITING;
  return stamp || written;
};

/** JSON laid out with two-space indents (a one-line API response becomes readable); undefined when it isn't JSON. */
export function prettyJson(path: string, content: string): string | undefined {
  if (!/\.json$/i.test(path) || content.length > 2_000_000) return undefined;
  try {
    return JSON.stringify(JSON.parse(content), null, 2);
  } catch {
    return undefined;
  }
}

/** What Beluga reads for a file that isn't text (a null byte in it). */
export const BINARY_TEXT = '[binary file]';

/** The file has text to copy, find in and show as source. */
export const hasText = (viewer: Pick<ViewerState, 'path' | 'image' | 'error' | 'content'>): boolean =>
  !viewer.image && !viewer.error && !isVisualFile(viewer.path) && viewer.content !== BINARY_TEXT;

/** How a file opens at first: big Markdown as source, everything else as itself. */
export const initialMode = (viewer: Pick<ViewerState, 'path' | 'content'>): ReaderMode => (isMarkdownFile(viewer.path) && viewer.content.length > LARGE_MARKDOWN ? 'source' : 'rendered');

export const ext = (p: string): string => /\.([\w-]+)$/.exec(p)?.[1]?.toLowerCase() ?? '';

/** Extensions shiki knows by another name. */
export const LANG: Record<string, string> = {
  ts: 'ts',
  tsx: 'tsx',
  mts: 'ts',
  cts: 'ts',
  js: 'js',
  jsx: 'jsx',
  mjs: 'js',
  cjs: 'js',
  json: 'json',
  jsonc: 'jsonc',
  json5: 'json5',
  sh: 'bash',
  bash: 'bash',
  zsh: 'bash',
  py: 'python',
  go: 'go',
  rs: 'rust',
  css: 'css',
  scss: 'scss',
  less: 'less',
  html: 'html',
  htm: 'html',
  vue: 'vue',
  svelte: 'svelte',
  md: 'markdown',
  mdx: 'mdx',
  yml: 'yaml',
  yaml: 'yaml',
  sql: 'sql',
  swift: 'swift',
  java: 'java',
  kt: 'kotlin',
  kts: 'kotlin',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  cc: 'cpp',
  hpp: 'cpp',
  cs: 'csharp',
  rb: 'ruby',
  php: 'php',
  toml: 'toml',
  xml: 'xml',
  graphql: 'graphql',
  lua: 'lua',
  dart: 'dart',
  ex: 'elixir',
  exs: 'elixir',
  tf: 'hcl',
};

/** The language a file's code is colored as (from its name). */
export const langOf = (path: string): string | undefined => {
  const name = path.split('/').pop()?.toLowerCase() ?? '';
  if (name === 'dockerfile') return 'docker';
  if (name === 'makefile') return 'make';
  const e = ext(path);
  return LANG[e] ?? (e || undefined);
};
