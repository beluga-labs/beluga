import { useLocalSearchParams } from 'expo-router';
import { Laptop } from 'lucide-react-native';
import { useState } from 'react';
import { Platform, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { fileIcon } from '../components/fileIcon';
import { type FileParams, sizeOf } from '../components/Outputs';
import { PageView } from '../components/PageView';
import { PdfPages } from '../components/PdfPages';
import { SaveButton } from '../components/SaveButton';
import { Header, Screen, useScrolled } from '../components/Screen';
import { TextView, Tool, Waiting } from '../components/TextView';
import { IconBadge, T } from '../components/ui';
import { shapeOf } from '../lib/file-shape';
import { useOutputText, useWorktreeText } from '../lib/file-text';
import { useComputerWords, useFile, useOutput } from '../lib/hooks';
import { calls } from '../lib/link/calls';
import type { OutputView } from '../lib/link/protocol';
import { store } from '../lib/store';
import { color } from '../lib/theme';
import { pdfPages } from '../modules/pdf-pages';
import { kindWords } from '../../../src/shared/typed-cells';

/**
 * The file page: every file that isn't a picture or a video opens here, wherever you tapped it (an
 * answer, a chat, a worktree's Files, a whale's report, a kept table), through `openFile`
 * (components/Outputs.tsx). Its name, what it is and Save on top; under them its text
 * (components/TextView.tsx), a PDF's pages, or that there's no preview. Pictures and videos have
 * the viewer (app/viewer.tsx), with the same Save in the same place.
 */
export default function FileScreen() {
  const w = useComputerWords();
  const insets = useSafeAreaInsets();
  const { scrolled, onScroll } = useScrolled();
  const p = useLocalSearchParams<FileParams>();
  const name = p.name ?? 'File';
  const early = shapeOf({ name, mime: p.mime, kind: p.kind });
  const output = useOutputText(p.path || early === 'pdf' || early === 'none' ? undefined : p.ref);
  const worktree = useWorktreeText(p.path ? p.from : undefined, p.path);
  const doc = p.path ? worktree : output;
  const shape = doc.binary && early !== 'pdf' ? 'none' : early;
  const text = shape !== 'pdf' && shape !== 'none';

  // What Save saves: the output as the chat knows it, a worktree's file once it's read, or a kept table's document.
  const latest = useOutput(p.ref);
  const file: OutputView | undefined = p.path ? doc.file : (latest ?? (p.ref ? { ref: p.ref as OutputView['ref'], name, kind: p.kind ?? (text ? 'text' : 'file') } : undefined));
  const size = doc.size ?? file?.size ?? (p.size ? Number(p.size) : undefined);

  const pages = shape === 'pdf' && (Platform.OS === 'ios' || pdfPages.available);
  const pdf = useFile(pages ? file?.ref : undefined, 'full');
  // It came, but the phone can't read it (a password, a broken file).
  const [unreadable, setUnreadable] = useState<string>();

  const onComputer = () =>
    void store.call(p.own ? calls.whaleFileOpen(p.sentinelId ?? '', p.own, name) : p.run ? calls.runFileOpen(p.run, p.file ?? name, name) : calls.documentOpen(p.sentinelId ?? '', p.metric ?? '', p.column ?? '', p.value ?? '', p.storage === '1', name)).then(
      () => store.toast({ text: `${name} is open on ${w.your}`, tone: 'ok' }),
      (e: Error) => store.toast({ text: e.message, tone: 'error' }),
    );
  // A kept document only: the computer opens it from where it's kept.
  const tools = p.sentinelId || p.run ? <Tool Icon={Laptop} label={`Open on ${w.your}`} onPress={onComputer} /> : undefined;

  const { Icon, tone } = fileIcon(name, false);
  const body = () => {
    if (text && doc.text !== undefined) return <TextView name={name} shape={shape} doc={doc} live={!p.path && !p.mime} raw={Boolean(p.path)} tools={tools} onScroll={onScroll} />;
    const error = text || p.path ? doc.error : undefined;
    const why = error ?? (pdf?.status === 'error' ? (pdf.error ?? 'Couldn’t get it.') : unreadable);
    if (!why && (text || (p.path && doc.loading))) return <Waiting />;
    if (!why && pages && file) {
      if (pdf?.status !== 'ready' || !pdf.uri) return <Waiting />;
      return pdfPages.available ? <PdfPages uri={pdf.uri} name={name} onError={setUnreadable} /> : <PageView name={name} uri={pdf.uri} />;
    }
    return (
      <>
        {tools ? <View style={{ flexDirection: 'row', paddingHorizontal: 16, paddingBottom: 10 }}>{tools}</View> : null}
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 30, paddingBottom: insets.bottom + 90, gap: 14 }}>
          <IconBadge Icon={Icon} tone={tone} size={64} />
          <T v="callout" c={color.text2} style={{ textAlign: 'center' }}>
            {why ?? 'No preview for this type of file.'}
          </T>
        </View>
      </>
    );
  };
  return (
    <Screen>
      <Header
        scrolled={scrolled}
        back
        title={name}
        lead={<IconBadge Icon={Icon} tone={tone} size={30} />}
        eyebrow={[kindWords(name, p.mime ?? ''), sizeOf(size), text && doc.more && doc.got ? `${sizeOf(doc.got)} shown` : ''].filter(Boolean).join(' · ')}
        right={<SaveButton o={file} topic={p.topic} reading={Boolean(p.path) && !file && doc.loading} />}
      />
      {body()}
    </Screen>
  );
}
