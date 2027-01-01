import { ChevronRight, FileText, Image as ImageIcon, Music, Table2 } from 'lucide-react-native';
import { type ComponentProps, useState } from 'react';
import { View } from 'react-native';
import { kindWords } from '../../../src/shared/typed-cells';
import type { WhaleFileView } from '../lib/link/protocol';
import { color } from '../lib/theme';
import { openDocument } from './TypedCell';
import { Card, Hairline, haptic, Press, T } from './ui';

const FIRST_FILES = 4;

/** Files a whale made for you, each opening in the phone's own viewer (a sound plays): on its page, and under its message. */
export function WhaleFiles({ files, sentinelId, note, style }: { readonly files: readonly WhaleFileView[]; readonly sentinelId: string; /** Said after a file's kind. */ readonly note?: (at: number) => string; readonly style?: ComponentProps<typeof Card>['style'] }) {
  const [all, setAll] = useState(false);
  return (
    <Card style={style}>
      {(all ? files : files.slice(0, FIRST_FILES)).map((f, i) => {
        const Icon = f.mime.startsWith('image/') ? ImageIcon : f.mime.startsWith('audio/') ? Music : f.mime === 'text/csv' || f.mime === 'text/tab-separated-values' ? Table2 : FileText;
        return (
          <View key={f.name}>
            {i ? <Hairline style={{ marginLeft: 46 }} /> : null}
            <Press onPress={() => openDocument({ ref: f.ref, name: f.label, mime: f.mime }, { own: sentinelId, name: f.name })} accessibilityLabel={`Open ${f.label}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 11, paddingHorizontal: 14 }}>
              <Icon size={18} color={color.text3} />
              <View style={{ flex: 1, gap: 2 }}>
                <T v="body" style={{ fontWeight: '500' }} numberOfLines={1}>
                  {f.label}
                </T>
                <T v="caption" numberOfLines={1}>
                  {[kindWords(f.label, f.mime), typeof f.at === 'number' ? note?.(f.at) : undefined].filter(Boolean).join('  ·  ')}
                </T>
              </View>
              <ChevronRight size={18} color={color.text3} />
            </Press>
          </View>
        );
      })}
      {files.length > FIRST_FILES ? (
        <Press haptics={false} onPress={() => (haptic.tap(), setAll((x) => !x))} accessibilityLabel={all ? 'Fewer files' : 'All files'} style={{ paddingVertical: 10, paddingHorizontal: 14 }}>
          <T v="callout" c={color.info} style={{ fontWeight: '600' }}>
            {all ? 'Fewer' : `All ${files.length} files`}
          </T>
        </Press>
      ) : null}
    </Card>
  );
}
