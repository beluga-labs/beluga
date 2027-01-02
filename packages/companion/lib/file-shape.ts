import { documentLook, soundMime } from '../../../src/shared/typed-cells';
import type { OutputView } from './link/protocol';

/** How the file page shows a file (app/file.tsx). Every one but `pdf` and `none` is text. */
export type FileShape = 'markdown' | 'json' | 'html' | 'svg' | 'text' | 'pdf' | 'none';

/** By its type when the computer said one (a kept table's document), else by its kind and name. `kind` is missing until a worktree's file is read. */
export function shapeOf(f: { readonly name: string; readonly mime?: string; readonly kind?: OutputView['kind'] }): FileShape {
  if (f.mime) {
    if (f.mime === 'image/svg+xml') return 'svg';
    const look = documentLook(f.mime);
    return look === 'image' || look === 'video' || look === 'audio' || look === 'other' ? 'none' : look;
  }
  if (f.kind === 'pdf' || /\.pdf$/i.test(f.name)) return 'pdf';
  if (f.kind === 'file') return 'none';
  if (f.kind === 'markdown' || /\.(md|markdown|mdx)$/i.test(f.name)) return 'markdown';
  if (f.kind === 'json' || /\.json$/i.test(f.name)) return 'json';
  if (/\.html?$/i.test(f.name)) return 'html';
  return /\.svg$/i.test(f.name) ? 'svg' : 'text';
}

/** Shown by a small picture of itself in a list: a picture, or a video's first frame. A sound has the kind `video` too, and nothing to see. */
export const hasThumb = (o: OutputView): boolean => o.kind === 'image' || (o.kind === 'video' && !soundMime(o.name));
