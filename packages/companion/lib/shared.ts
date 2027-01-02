import { File } from 'expo-file-system';
import { getResolvedSharedPayloadsAsync, getSharedPayloads } from 'expo-sharing';
import type { Attachment } from './composer';

/** What another app shared with Beluga: its files (copied into the app's cache), and its words (a link, a caption). `missed`: files that app didn't let us read. */
export async function takeShared(): Promise<{ readonly text: string; readonly files: readonly Attachment[]; readonly missed: readonly string[] }> {
  const all = getSharedPayloads();
  const isWords = (p: { shareType: string }): boolean => p.shareType === 'text' || p.shareType === 'url';
  const text = all.filter(isWords).map((p) => p.value).join('\n');
  // Only with files: resolving a link alone would open its page.
  const got = all.every(isWords) ? [] : (await getResolvedSharedPayloadsAsync()).filter((p) => !isWords(p));
  const files: Attachment[] = [];
  const missed: string[] = [];
  for (const p of got) {
    const name = p.originalName || 'file';
    // A copy that failed leaves its name and no file.
    const copy = p.contentUri ? new File(p.contentUri) : undefined;
    if (copy?.exists) files.push({ name, mime: p.contentMimeType || p.mimeType || 'application/octet-stream', uri: copy.uri, size: copy.size });
    else missed.push(name);
  }
  return { text, files, missed };
}
