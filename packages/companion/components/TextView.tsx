import { ArrowDownToLine, ChevronDown, ChevronUp, Search, WrapText, X, WandSparkles } from 'lucide-react-native';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, type NativeScrollEvent, type NativeSyntheticEvent, Platform, ScrollView, Text, TextInput, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { blockStates, type TokenKind, tokenize } from '../lib/highlight';
import type { FileShape } from '../lib/file-shape';
import type { FileText } from '../lib/file-text';
import { color, ink, tint, type } from '../lib/theme';
import { langOf } from '../../../src/shared/file-lang';
import type { IconLike } from './AgentMark';
import { Prose } from './Conv';
import { sizeOf } from './Outputs';
import { PageView } from './PageView';
import { Card, haptic, Press, T } from './ui';

/** The most of a web page or an SVG fetched to show it drawn; a longer one shows as its text. */
const PAGE_MAX = 4 * 1024 * 1024;
const LINE_H = 18;
const tokenColor = (k: TokenKind): string => (k === 'keyword' ? ink.lavender : k === 'string' ? ink.mint : k === 'number' ? ink.peach : k === 'type' ? ink.sky : k === 'comment' ? color.text3 : k === 'heading' ? ink.lavender : color.text);

/** A pill over the file page's content: Find, Wrap, Open on your computer. */
export function Tool({ on = false, Icon, label, onPress }: { readonly on?: boolean; readonly Icon: IconLike; readonly label: string; readonly onPress: () => void }) {
  return (
    <Press onPress={onPress} accessibilityLabel={label} style={{ height: 34, paddingHorizontal: 12, borderRadius: 17, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: on ? tint.sky : color.card }}>
      <Icon color={on ? color.info : color.text2} size={15} />
      <T v="caption" c={on ? color.info : color.text2} style={{ fontWeight: '600' }}>
        {label}
      </T>
    </Press>
  );
}

/** `text` with each `q` in it marked (the one you're at, stronger). */
function marked(text: string, q: string, here: boolean): ReactNode {
  const low = text.toLowerCase();
  if (!q || !low.includes(q)) return text;
  const parts: ReactNode[] = [];
  let at = 0;
  for (let i = low.indexOf(q); i >= 0; i = low.indexOf(q, at)) {
    parts.push(
      text.slice(at, i),
      <Text key={i} style={{ backgroundColor: here ? tint.peach : tint.butter, color: here ? color.claude : color.warn }}>
        {text.slice(i, i + q.length)}
      </Text>,
    );
    at = i + q.length;
  }
  return [...parts, text.slice(at)];
}

/**
 * Any text on the file page (app/file.tsx), read-only: monospace with line numbers and colours by
 * language, wrap or not, find with next and previous. Markdown, JSON, a web page and an SVG show
 * formatted first (`Formatted` shows their text). `live`: a log may still be written, so Follow keeps
 * its end in view as it grows.
 */
export function TextView({ name, shape, doc, live, raw, tools, onScroll }: { readonly name: string; readonly shape: FileShape; readonly doc: FileText; readonly live: boolean; /** Code you look through (a worktree's Files): a web page shows its text first. */ readonly raw: boolean; readonly tools?: ReactNode; readonly onScroll: (e: NativeSyntheticEvent<NativeScrollEvent>) => void }) {
  const insets = useSafeAreaInsets();
  const isLog = /\.(log|out)$/i.test(name);
  const drawn = shape === 'html' || shape === 'svg';
  const [formatted, setFormatted] = useState(!(raw && drawn));
  const [wrap, setWrap] = useState(!isLog && !raw);
  const [follow, setFollow] = useState(live && isLog);
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [hit, setHit] = useState(0);
  const list = useRef<FlatList<string>>(null);

  const text = useMemo(() => {
    if (shape !== 'json' || !formatted) return doc.text ?? '';
    try {
      return JSON.stringify(JSON.parse(doc.text ?? ''), null, 2);
    } catch {
      return doc.text ?? '';
    }
  }, [doc.text, shape, formatted]);
  const lang = isLog ? undefined : langOf(name);
  const lines = useMemo(() => text.replace(/\n$/, '').split('\n'), [text]);
  const blocks = useMemo(() => blockStates(lines, lang), [lines, lang]);
  const q = query.toLowerCase();
  const hits = useMemo(() => (q ? lines.flatMap((l, i) => (l.toLowerCase().includes(q) ? [i] : [])) : []), [lines, q]);
  const gutter = Math.max(3, String(lines.length).length) * 7.5 + 8;

  const page = drawn && formatted && (doc.size ?? 0) <= PAGE_MAX;
  const prose = shape === 'markdown' && formatted;
  const asLines = !page && !prose;
  // A page is drawn once it's all here; a log you follow gets what was added to it.
  useEffect(() => {
    if ((page || follow) && doc.more && !doc.loading) doc.load();
  }, [page, follow, doc.more, doc.loading, doc.got, doc.size]);
  useEffect(() => {
    if (follow && lines.length) setTimeout(() => list.current?.scrollToEnd({ animated: true }), 30);
  }, [lines.length, follow]);

  const jump = (dir: 1 | -1) => {
    if (!hits.length) return;
    const next = (hit + dir + hits.length) % hits.length;
    setHit(next);
    setFollow(false);
    haptic.tap();
    list.current?.scrollToIndex({ index: hits[next]!, viewPosition: 0.35, animated: true });
  };
  const find = () => {
    // What's found is marked in the lines.
    if (!asLines) setFormatted(false);
    setSearching(true);
  };

  const renderLine = ({ item, index }: { item: string; index: number }) => {
    const here = Boolean(q) && hits[hit] === index;
    const said = lang ? undefined : /✘|FAIL|Error|error:/.test(item) ? color.error : /^\s*✓/.test(item) ? color.text2 : undefined;
    return (
      <View style={{ flexDirection: 'row', paddingRight: 12, backgroundColor: here ? tint.peach : undefined }}>
        <Text style={[type.mono, { width: gutter, color: color.text3, fontSize: 11, textAlign: 'right', marginRight: 10, opacity: 0.7 }]}>{index + 1}</Text>
        <Text style={[type.mono, { color: said ?? color.text, flexShrink: wrap ? 1 : 0 }, Platform.OS === 'web' ? ({ whiteSpace: wrap ? 'pre-wrap' : 'pre' } as object) : null]} numberOfLines={wrap ? undefined : 1}>
          {item
            ? tokenize(item, lang, blocks[index]).map((tk, k) => (
                <Text key={k} style={{ color: said ?? tokenColor(tk.kind), fontStyle: tk.kind === 'comment' ? 'italic' : 'normal', fontWeight: tk.kind === 'heading' ? '700' : 'normal' }}>
                  {marked(tk.text, q, here)}
                </Text>
              ))
            : ' '}
        </Text>
      </View>
    );
  };

  const body = page ? (
    doc.more ? (
      <Waiting />
    ) : (
      <PageView name={name} {...(shape === 'svg' ? { svg: text } : { html: text })} />
    )
  ) : prose ? (
    <ScrollView onScroll={onScroll} scrollEventThrottle={32} contentContainerStyle={{ padding: 20, paddingBottom: insets.bottom + 40 }}>
      <Prose prose={{ text: text.replace(/^\|.*\|$/gm, (row) => (/^\|[-| ]+\|$/.test(row) ? '' : row.split('|').filter(Boolean).map((c) => c.trim()).join('  ·  '))), code: [] }} size={15} />
      {doc.more ? <More doc={doc} /> : null}
    </ScrollView>
  ) : (
    <FlatList
      ref={list}
      data={lines}
      keyExtractor={(_, i) => String(i)}
      renderItem={renderLine}
      initialNumToRender={60}
      getItemLayout={wrap ? undefined : (_, i) => ({ length: LINE_H, offset: 12 + LINE_H * i, index: i })}
      windowSize={12}
      onScrollToIndexFailed={(e) => setTimeout(() => list.current?.scrollToIndex({ index: e.index, animated: false }), 60)}
      onScrollBeginDrag={() => follow && setFollow(false)}
      onScroll={onScroll}
      scrollEventThrottle={32}
      contentContainerStyle={{ paddingVertical: 12, paddingBottom: insets.bottom + 40, minWidth: wrap ? undefined : 1400 }}
      ListFooterComponent={doc.more && !follow ? <More doc={doc} start={!wrap} /> : undefined}
    />
  );

  return (
    <>
      <Animated.View entering={FadeIn.duration(180)} style={{ paddingHorizontal: 16, paddingBottom: 10 }}>
        {searching ? (
          <Card r={18} style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, height: 42, gap: 8 }}>
            <Search color={color.text2} size={16} />
            <TextInput
              autoFocus
              value={query}
              onChangeText={(next) => {
                setQuery(next);
                setHit(0);
              }}
              placeholder="Find in file"
              placeholderTextColor={color.text3}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              onSubmitEditing={() => jump(1)}
              style={{ flex: 1, color: color.text, fontSize: 15, ...(Platform.OS === 'web' ? ({ outlineStyle: 'none', fontSize: 16 } as object) : {}) }}
            />
            <T v="caption" style={{ fontVariant: ['tabular-nums'] }}>
              {query ? `${hits.length ? hit + 1 : 0}/${hits.length}` : ''}
            </T>
            <Press onPress={() => jump(-1)} hitSlop={6} accessibilityLabel="Previous">
              <ChevronUp color={color.text2} size={20} />
            </Press>
            <Press onPress={() => jump(1)} hitSlop={6} accessibilityLabel="Next">
              <ChevronDown color={color.text2} size={20} />
            </Press>
            <Press
              onPress={() => {
                setSearching(false);
                setQuery('');
              }}
              hitSlop={6}
              accessibilityLabel="Close find"
            >
              <X color={color.text2} size={18} />
            </Press>
          </Card>
        ) : (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            <Tool Icon={Search} label="Find" onPress={find} />
            {shape === 'text' ? null : <Tool on={formatted} Icon={WandSparkles} label="Formatted" onPress={() => setFormatted((f) => !f)} />}
            {asLines ? <Tool on={wrap} Icon={WrapText} label="Wrap" onPress={() => setWrap((w) => !w)} /> : null}
            {asLines && live ? <Tool on={follow} Icon={ArrowDownToLine} label={follow ? 'Following' : 'Follow'} onPress={() => setFollow((f) => !f)} /> : null}
            {tools}
          </ScrollView>
        )}
      </Animated.View>
      <View style={{ flex: 1, marginHorizontal: 10, borderRadius: 18, overflow: 'hidden', backgroundColor: color.card, borderWidth: 0.5, borderColor: color.hairline }}>
        {asLines && !wrap ? (
          <ScrollView horizontal bounces={false} contentContainerStyle={{ flexGrow: 1 }}>
            {body}
          </ScrollView>
        ) : (
          body
        )}
      </View>
    </>
  );
}

export function Waiting() {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
      <ActivityIndicator color={color.text2} />
    </View>
  );
}

function More({ doc, start = false }: { readonly doc: FileText; /** At the left, under lines wider than the screen. */ readonly start?: boolean }) {
  return (
    <Press onPress={doc.load} disabled={doc.loading} style={{ alignSelf: start ? 'flex-start' : 'center', marginLeft: start ? 16 : 0, marginTop: 14, height: 34, paddingHorizontal: 16, borderRadius: 17, justifyContent: 'center', backgroundColor: color.sunken }}>
      <T v="caption" c={color.text}>
        {doc.loading ? 'Loading…' : `Load more · ${sizeOf((doc.size ?? 0) - doc.got)} left`}
      </T>
    </Press>
  );
}
