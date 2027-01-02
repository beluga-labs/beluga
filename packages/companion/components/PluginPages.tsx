import { Image } from 'expo-image';
import { Blocks, BookOpen, ChartColumn, CircleCheck, Folder, Globe, type LucideIcon, NotebookPen, Sparkles, Terminal } from 'lucide-react-native';
import { View } from 'react-native';
import { openFull } from '../lib/full';
import { useComputerWords } from '../lib/hooks';
import type { PluginPageView } from '../lib/link/protocol';
import { color } from '../lib/theme';
import { HomeRow, RowCard } from './HomeRows';
import { IconBadge, T } from './ui';

/** Beluga's icons a plugin may name for its place (packages/mac/src/components/Icon.tsx), as the phone draws them. */
const NAMED: Readonly<Record<string, LucideIcon>> = { book: BookOpen, notes: NotebookPen, chart: ChartColumn, task: CircleCheck, folder: Folder, globe: Globe, sparkles: Sparkles, terminal: Terminal };

/** The pages of your plugins (BLG-2003). They are the computer's own, so a tap opens one in Full Beluga. */
export function PluginPages({ pages }: { readonly pages: readonly PluginPageView[] }) {
  const w = useComputerWords();
  return (
    <View style={{ gap: 12 }}>
      <RowCard>{pages.map((p) => <HomeRow key={p.topic} lead={<Mark icon={p.icon} />} title={p.title} line={p.plugin === p.title ? 'Plugin' : p.plugin} onPress={() => void openFull({ topic: p.topic })} />)}</RowCard>
      <T v="caption" c={color.text3} style={{ paddingHorizontal: 20 }}>
        {`They open in Full Beluga. Turn plugins on and off there or on ${w.your}, in Settings › Plugins.`}
      </T>
    </View>
  );
}

function Mark({ icon }: { readonly icon: string | undefined }) {
  if (!icon?.startsWith('data:')) return <IconBadge Icon={(icon && NAMED[icon]) || Blocks} tone="plain" size={34} />;
  return (
    <View style={{ width: 34, height: 34, alignItems: 'center', justifyContent: 'center' }}>
      <Image source={{ uri: icon }} tintColor={color.text2} contentFit="contain" style={{ width: 20, height: 20 }} accessible={false} />
    </View>
  );
}
