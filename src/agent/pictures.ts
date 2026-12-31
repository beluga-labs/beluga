import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { mediaTypeOf, smallAttachmentsDir } from '../core/attachments.js';
import { MAX_PIXELS } from '../image/decode.js';
import { smallPicture } from '../image/small-picture.js';
import type { SmallPicture } from '../image/small-picture-make.js';

/** Pictures as an agent gets them: smaller when that is worth it (image/small-picture.ts). The files people see never change. */

export interface AgentPicture {
  readonly data: Buffer;
  readonly mediaType: ReturnType<typeof mediaTypeOf>;
}

/** An attached picture's bytes for an agent. `asIs`: never smaller (AgentRunInput.picturesAsIs). Throws when the file can't be read. */
export async function pictureFor(file: string, asIs = false): Promise<AgentPicture> {
  const data = await readFile(file);
  const small = asIs ? undefined : await smallPicture(data);
  return small ? { data: Buffer.from(small.bytes), mediaType: 'image/webp' } : { data, mediaType: mediaTypeOf(file) };
}

/** An attached picture as a file, for an agent that takes a path: a smaller copy, or `file` itself. Never throws. */
export async function pictureFileFor(file: string, asIs = false, dir = smallAttachmentsDir()): Promise<string> {
  if (asIs) return file;
  try {
    const small = await smallPicture(await readFile(file));
    if (!small) return file;
    await mkdir(dir, { recursive: true });
    const out = path.join(dir, `${path.basename(file)}.webp`);
    // Whole at once: another run may be reading its copy.
    const next = path.join(dir, `.${randomUUID()}.part`);
    await writeFile(next, small.bytes);
    await rename(next, out);
    return out;
  } catch {
    return file;
  }
}

/** What Claude Code's Read returns for a picture. */
interface ReadPicture {
  readonly type: 'image';
  readonly file: { readonly base64: string; readonly dimensions?: { readonly originalWidth?: number; readonly originalHeight?: number; readonly displayWidth?: number; readonly displayHeight?: number } };
}

/** PostToolUse for Claude's Read: a picture it opened goes to the model smaller. Every other result stays as it is. */
export const smallerRead: HookCallback = async (hook) => {
  if (hook.hook_event_name !== 'PostToolUse' || hook.tool_name !== 'Read' || !isReadPicture(hook.tool_response)) return {};
  const { file } = hook.tool_response;
  const { originalWidth = 0, originalHeight = 0 } = file.dimensions ?? {};
  // Claude Code has made it smaller already, but the limit is on the file.
  if (originalWidth * originalHeight > MAX_PIXELS) return {};
  const small = await smallPicture(Buffer.from(file.base64, 'base64'));
  if (!small) return {};
  const original = originalSize(file.dimensions, small);
  const dimensions = { originalWidth: original.width, originalHeight: original.height, displayWidth: small.width, displayHeight: small.height };
  const resized = small.width !== small.from.width || small.height !== small.from.height;
  return {
    hookSpecificOutput: {
      hookEventName: 'PostToolUse',
      updatedToolOutput: { ...hook.tool_response, file: { ...file, base64: Buffer.from(small.bytes).toString('base64'), type: 'image/webp', dimensions } },
      ...(resized ? { additionalContext: sizeNote(small, original) } : {}),
    },
  };
};

function isReadPicture(said: unknown): said is ReadPicture {
  const r = said as { type?: unknown; file?: { base64?: unknown } } | null | undefined;
  return r?.type === 'image' && typeof r.file?.base64 === 'string';
}

/** The size of the file Claude opened, the way up the new picture is. Claude Code may have made it smaller already. */
function originalSize(said: ReadPicture['file']['dimensions'], small: SmallPicture): { width: number; height: number } {
  const { originalWidth: width, originalHeight: height } = said ?? {};
  if (!width || !height) return small.from;
  const onItsSide = width > height !== small.width > small.height && width !== height && small.width !== small.height;
  return onItsSide ? { width: height, height: width } : { width, height };
}

/** Claude Code's own note on the size is written before the hook, so it is wrong now: this one replaces it. */
function sizeNote(small: SmallPicture, original: { width: number; height: number }): string {
  const factor = Number((Math.max(original.width, original.height) / Math.max(small.width, small.height)).toFixed(4));
  return `[Image: original ${original.width}x${original.height}, displayed at ${small.width}x${small.height}. Multiply coordinates by ${factor} to map to original image. Use this size and this factor. Ignore the size and the factor in the earlier note for this image.]`;
}
