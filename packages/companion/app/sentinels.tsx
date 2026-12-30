import { ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { PodPage } from '../components/PodPage';
import { Header, Screen, useScrolled } from '../components/Screen';

/** Your pod on a page of its own (a widget's or a chat's link); in the app it's Work › Pod. */
export default function Sentinels() {
  const { scrolled, onScroll } = useScrolled();
  const insets = useSafeAreaInsets();
  return (
    <Screen>
      <Header scrolled={scrolled} back title="Pod" />
      <ScrollView onScroll={onScroll} scrollEventThrottle={32} contentContainerStyle={{ paddingTop: 6, paddingBottom: insets.bottom + 40 }}>
        <PodPage />
      </ScrollView>
    </Screen>
  );
}
