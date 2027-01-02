import { type ComponentProps, useState } from 'react';
import { kindWords } from '../../../src/shared/typed-cells';
import type { WhaleFileView } from '../lib/link/protocol';
import { color } from '../lib/theme';
import { FileRow } from './Outputs';
import { openDocument } from './TypedCell';
import { Card, haptic, Press, T } from './ui';

const FIRST_FILES = 4;

/** Files a whale made for you, each opening as any file does (a sound plays): on its page, and under its message. */
export function WhaleFiles({ files, sentinelId, note, style }: { readonly files: readonly WhaleFileView[]; readonly sentinelId: string; /** Said after a file's kind. */ readonly note?: (at: number) => string; readonly style?: ComponentProps<typeof Card>['style'] }) {
  const [all, setAll] = useState(false);
  return (
    <Card style={style}>
      {(all ? files : files.slice(0, FIRST_FILES)).map((f, i) => (
        <FileRow key={f.name} first={!i} name={f.label} sub={[kindWords(f.label, f.mime), typeof f.at === 'number' ? note?.(f.at) : undefined].filter(Boolean).join('  ·  ')} onPress={() => openDocument({ ref: f.ref, name: f.label, mime: f.mime }, { own: sentinelId, name: f.name })} />
      ))}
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
