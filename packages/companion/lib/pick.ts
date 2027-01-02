import * as DocumentPicker from 'expo-document-picker';
import { File } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { FilePlus, ImagePlus } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { Platform } from 'react-native';
import type { Option } from '../components/Options';
import { type Attachment, withAttachments } from './composer';
import { MAX_UPLOADS } from './link/protocol';
import { store } from './store';

/** Up to `limit` photos at once, in the order they were tapped, compressed (they travel over the link). */
async function pickPhotos(limit: number): Promise<readonly Attachment[]> {
  const several = limit > 1;
  const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.6, allowsMultipleSelection: several, ...(several ? { selectionLimit: limit, orderedSelection: true } : {}), exif: false });
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  return (r.assets ?? []).map((a, i) => ({ name: a.fileName ?? `photo-${stamp}${i ? `-${i + 1}` : ''}.jpg`, mime: a.mimeType ?? 'image/jpeg', uri: a.uri, size: a.fileSize }));
}

/** Files of any type, several at once. */
async function pickFiles(): Promise<readonly Attachment[]> {
  const r = await DocumentPicker.getDocumentAsync({ type: '*/*', multiple: true, copyToCacheDirectory: true });
  return (r.assets ?? []).map((a) => ({ name: a.name, mime: a.mimeType || 'application/octet-stream', uri: a.uri, size: a.size }));
}

/** What goes with the message being written: the list, and the ways to add to it (each adds after what's there). */
export function useAttachments(start: readonly Attachment[] = []) {
  const [list, setList] = useState(start);
  const now = useRef(list);
  now.current = list;
  const add = (from: (limit: number) => Promise<readonly Attachment[]>) => async () => {
    try {
      const { list: next, left } = withAttachments(now.current, await from(MAX_UPLOADS - now.current.length));
      setList(next);
      if (left) store.toast({ text: left, tone: 'info' });
    } catch (e) {
      store.toast({ text: (e as Error).message, tone: 'error' });
    }
  };
  const options: readonly Option[] = [
    { Icon: ImagePlus, label: 'Photos', tone: 'sky', onPress: () => void add(pickPhotos)() },
    { Icon: FilePlus, label: 'Files', tone: 'butter', onPress: () => void add(pickFiles)() },
  ];
  return { list, full: list.length >= MAX_UPLOADS, options, remove: (uri: string) => setList((l) => l.filter((a) => a.uri !== uri)), clear: () => setList([]) };
}

const bytesOf = async (uri: string): Promise<Uint8Array> => (Platform.OS === 'web' ? new Uint8Array(await (await fetch(uri)).arrayBuffer()) : new File(uri).bytes());

/** Send them to the computer (`on`: one of yours, over its own link): their `up:` refs, in order, to name in the message. One at a time, so only one is in memory. */
export async function upload(files: readonly Attachment[], on?: string): Promise<string[]> {
  const refs: string[] = [];
  for (const f of files) refs.push(await store.put(f.name, f.mime, await bytesOf(f.uri), on));
  return refs;
}
