import { Image } from 'expo-image';
import { router } from 'expo-router';
import { ChevronRight, Files, ImageIcon, Play } from 'lucide-react-native';
import { createContext, useContext, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, View, type ViewStyle } from 'react-native';
import { hasThumb } from '../lib/file-shape';
import { useFile } from '../lib/hooks';
import type { OutputView } from '../lib/link/protocol';
import { store } from '../lib/store';
import { color, elevation, radius } from '../lib/theme';
import { turnFiles } from '../lib/turn-files';
import { fileIcon } from './fileIcon';
import { Sheet } from './Sheet';
import { Hairline, IconBadge, Press, T } from './ui';

/**
 * Files, wherever the phone lists them. Two looks: a picture or a video is its thumbnail (fetched by
 * ref, thumb first; the full image only when opened, a video streamed only when played), and any
 * other file is a row with its icon, name and size. One way in, `openFile`: what you look at or play
 * (a picture, a video, a sound) in the viewer (app/viewer.tsx), everything else on the file page
 * (app/file.tsx), both with Save.
 */

export type Origin = { x: number; y: number; w: number; h: number };

/** The conversation the outputs on screen are from: what's saved from them goes with it (BLG-124). */
export const OutputsTopic = createContext<string | undefined>(undefined);

/** What the file page is told (app/file.tsx), all in its address: an output by its ref, or a worktree's file by where it is. */
export type FileParams = { name: string; ref?: string; kind?: OutputView['kind']; size?: string; /** The conversation what's saved goes with. */ topic?: string; /** A worktree's file: the worktree, and its path in it. */ from?: string; path?: string; /** A kept document's type, and where it is (TypedCell.tsx). */ mime?: string; sentinelId?: string; metric?: string; column?: string; value?: string; storage?: string; run?: string; file?: string; own?: string };

/** What the viewer shows. A sound too: its kind is `video`, and it plays in the same player. */
const inViewer = (o: OutputView): boolean => o.kind === 'image' || o.kind === 'video';

/**
 * Open a file, from anywhere. A picture, a video or a sound: the viewer, a page for each one in the list it
 * was tapped in, growing from its place. Any other file: the file page.
 */
export function openFile(o: OutputView, { group = [], origin, topic, where }: { readonly group?: readonly OutputView[]; readonly origin?: Origin; readonly topic?: string; readonly where?: Partial<FileParams> } = {}): void {
  if (!inViewer(o)) return router.push({ pathname: '/file', params: { ref: o.ref, name: o.name, kind: o.kind, ...(o.size !== undefined ? { size: String(o.size) } : {}), ...(topic ? { topic } : {}), ...where } });
  const pictures = group.filter(inViewer);
  const items = pictures.some((g) => g.ref === o.ref) ? pictures : [o];
  store.gallery = { items, index: items.findIndex((g) => g.ref === o.ref), origin, ...(topic ? { topic: topic as never } : {}) };
  router.push('/viewer');
}

/** The same page for a worktree's file, by its path (the computer's file gate reads it). */
export const openPath = (from: string, path: string, topic?: string): void => router.push({ pathname: '/file', params: { name: path.split('/').pop() ?? path, from, path, ...(topic ? { topic } : {}) } });

export const sizeOf = (n?: number): string => (n === undefined ? '' : n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** A picture, or a video's first frame. */
export function Thumb({ o, group, w, h, style, onOpen }: { readonly o: OutputView; readonly group: readonly OutputView[]; readonly w: number; readonly h: number; readonly style?: ViewStyle; readonly onOpen?: (o: OutputView) => void }) {
  const ref = useRef<React.ComponentRef<typeof View>>(null);
  const image = o.kind === 'image';
  const file = useFile(o.ref, 'thumb');
  const { Icon, tone } = fileIcon(o.name, false);
  const topic = useContext(OutputsTopic);
  const open = () => {
    if (onOpen) return onOpen(o);
    if (!ref.current) return openFile(o, { group, topic });
    ref.current.measureInWindow((x: number, y: number, mw: number, mh: number) => openFile(o, { group, origin: { x, y, w: mw, h: mh }, topic }));
  };
  return (
    <Press onPress={open} accessibilityLabel={o.name} style={[{ width: w, height: h, borderRadius: radius.m, overflow: 'hidden', backgroundColor: elevation.raised.surface, borderWidth: 1, borderColor: elevation.raised.border }, style]}>
      <View ref={ref} collapsable={false} style={{ flex: 1 }}>
        {image ? (
          file?.uri ? (
            <Image source={{ uri: file.uri }} style={{ flex: 1 }} contentFit="cover" transition={260} />
          ) : (
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>{file?.status === 'error' ? <ImageIcon color={color.text3} size={22} /> : <ActivityIndicator color={color.text3} />}</View>
          )
        ) : file?.uri ? (
          <View style={{ flex: 1 }}>
            <Image source={{ uri: file.uri }} style={{ flex: 1 }} contentFit="cover" transition={260} />
            <PlayMark size={Math.min(40, Math.round(Math.min(w, h) * 0.34))} />
          </View>
        ) : (
          // A computer that can't make a video's first frame says so.
          <View style={{ flex: 1, padding: 12, justifyContent: 'space-between' }}>
            <IconBadge Icon={Icon} tone={tone} size={34} square />
            <View>
              <T v="callout" c={color.text} numberOfLines={1} ellipsizeMode="middle" style={{ fontWeight: '600', fontSize: 13.5 }}>
                {o.name}
              </T>
              <T v="caption" style={{ marginTop: 2 }}>
                {sizeOf(o.size)}
              </T>
            </View>
          </View>
        )}
      </View>
    </Press>
  );
}

/** A video's mark over its first frame: a quiet round chip, no glow. */
export function PlayMark({ size = 40 }: { readonly size?: number }) {
  return (
    <View pointerEvents="none" style={[StyleSheet.absoluteFill, { alignItems: 'center', justifyContent: 'center' }]}>
      <View style={{ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: color.onStageChip }}>
        <Play color={color.onStage} fill={color.onStage} size={Math.round(size * 0.42)} style={{ marginLeft: size * 0.06 }} />
      </View>
    </View>
  );
}

/**
 * One file in a list, and a folder in Files: its icon, its name, and a line under it (its size). Any
 * list of files is made of these.
 */
export function FileRow({ name, sub, dir = false, first, onPress }: { readonly name: string; readonly sub?: string; readonly dir?: boolean; readonly first: boolean; readonly onPress: () => void }) {
  const { Icon, tone } = fileIcon(name, dir);
  return (
    <>
      {first ? null : <Hairline style={{ marginLeft: 58 }} />}
      <Press scaleTo={0.985} onPress={onPress} accessibilityLabel={sub ? `${name}, ${sub}` : name} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 12 }}>
        <IconBadge Icon={Icon} tone={tone} size={32} />
        <View style={{ flex: 1 }}>
          <T v="body" numberOfLines={1} ellipsizeMode="middle" style={{ fontWeight: dir ? '600' : '500', fontSize: 15 }}>
            {name}
          </T>
          {sub ? (
            <T v="caption" numberOfLines={1}>
              {sub}
            </T>
          ) : null}
        </View>
        {dir ? <ChevronRight color={color.text3} size={18} /> : null}
      </Press>
    </>
  );
}

/** Files as rows on one card. */
export function FileRows({ items, onOpen, style }: { readonly items: readonly OutputView[]; readonly onOpen?: (o: OutputView) => void; readonly style?: ViewStyle }) {
  const topic = useContext(OutputsTopic);
  return (
    <View style={[{ borderRadius: radius.l, overflow: 'hidden', backgroundColor: elevation.raised.surface, borderWidth: 1, borderColor: elevation.raised.border }, style]}>
      {items.map((o, i) => (
        <FileRow key={o.ref} first={!i} name={o.name} sub={sizeOf(o.size)} onPress={() => (onOpen ?? ((f) => openFile(f, { group: items, topic })))(o)} />
      ))}
    </View>
  );
}

/** Everything in a list of files: the pictures as a grid on top, the rest as rows under them. */
export function FileList({ items, cols = 3, gap = 8, onOpen }: { readonly items: readonly OutputView[]; readonly cols?: number; readonly gap?: number; readonly onOpen?: (o: OutputView) => void }) {
  const [width, setWidth] = useState(0);
  const pictures = items.filter(hasThumb);
  const files = items.filter((o) => !hasThumb(o));
  const w = Math.floor((width - gap * (cols - 1)) / cols);
  return (
    <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={{ gap: 16 }}>
      {pictures.length && width ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap }}>
          {pictures.map((o) => (
            <Thumb key={o.ref} o={o} group={pictures} w={w} h={Math.round(w * (o.kind === 'image' ? 1.3 : 0.8))} onOpen={onOpen} />
          ))}
        </View>
      ) : null}
      {files.length ? <FileRows items={files} onOpen={onOpen} /> : null}
    </View>
  );
}

/** A turn's outputs, compact (BLG-71): a few pictures, and the rest behind one chip (BLG-1446). */
const TURN_H = 84;

/**
 * What one answer made: only the pictures it talks about (else its newest), at most three, the files
 * it names or gave you as rows, and one "N files" chip for everything else, which opens them in a sheet. A busy answer that wrote a whole
 * folder of screenshots and notes stays one short row (lib/turn-files.ts picks).
 */
export function TurnOutputs({ items, words = '' }: { readonly items: readonly OutputView[]; readonly words?: string }) {
  const [open, setOpen] = useState(false);
  const { pics, named, hidden } = turnFiles(items, words);
  const one = pics.length === 1;
  return (
    <View style={{ gap: 8 }}>
      {pics.length ? (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          {pics.map((o) => (
            <Thumb key={o.ref} o={o} group={pics} w={one ? 150 : 96} h={one ? 110 : TURN_H} />
          ))}
        </View>
      ) : null}
      {named.length ? <FileRows items={named} /> : null}
      {hidden ? (
        <Press onPress={() => setOpen(true)} accessibilityLabel={`All ${items.length} files from this answer`} style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, height: 32, paddingHorizontal: 12, borderRadius: 16, backgroundColor: color.sunken }}>
          <Files color={color.text2} size={14} />
          <T v="caption" c={color.text} style={{ fontWeight: '600' }}>
            {pics.length || named.length ? `+${hidden} more` : `${hidden} ${hidden === 1 ? 'file' : 'files'}`}
          </T>
        </Press>
      ) : null}
      <FilesSheet items={items} visible={open} onClose={() => setOpen(false)} title="Files from this answer" />
    </View>
  );
}

/** Files in a sheet. */
export function FilesSheet({ items, visible, onClose, title, sub }: { readonly items: readonly OutputView[]; readonly visible: boolean; readonly onClose: () => void; readonly title: string; readonly sub?: string }) {
  const topic = useContext(OutputsTopic);
  const pictures = items.filter(hasThumb).length;
  const files = items.length - pictures;
  // The sheet is a window above every page: what it opens came up under it. It goes first.
  const openIt = (o: OutputView) => {
    onClose();
    setTimeout(() => openFile(o, { group: items, topic }), 300);
  };
  return (
    <Sheet
      window
      visible={visible}
      onDismiss={onClose}
      header={
        <View style={{ paddingHorizontal: 20, paddingBottom: 12 }}>
          <T v="title" style={{ fontSize: 20 }}>
            {title}
          </T>
          <T v="caption">{sub ?? [pictures ? `${pictures} ${pictures === 1 ? 'picture' : 'pictures'}` : '', files ? `${files} ${files === 1 ? 'file' : 'files'}` : ''].filter(Boolean).join(' · ')}</T>
        </View>
      }
    >
      <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 20 }}>
        <FileList items={items} onOpen={openIt} />
      </ScrollView>
    </Sheet>
  );
}
