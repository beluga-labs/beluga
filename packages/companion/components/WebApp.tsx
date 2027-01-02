import { SquarePlus } from 'lucide-react-native';
import { useCallback, useEffect, useState } from 'react';
import { Image, Linking, View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { APP_ONLY, APP_URL, INSTALL_CHANGED, installShows, INSTALL_SIGNS, INSTALL_STEPS, INSTALL_TITLE, INSTALL_WHY, type InstallStep, MOVES_TITLE, MOVES_WHY, NOTIFY_TITLE, NOTIFY_WHY, type WebApp, webApp } from '../../../src/shared/web-app';
import { prefs } from '../lib/notifications';
import { store } from '../lib/store';
import { color } from '../lib/theme';
import { Sheet } from './Sheet';
import { Button, Card, Press, Row, T } from './ui';

/**
 * Companion installed from a phone's browser (docs/web.md, Installing it): Home offers it once, on a second visit, then
 * notifications once it's installed; Settings has both always. The whole Beluga's page says the same in its own look
 * (packages/mac/src/web/WebAppLayer.tsx). Nothing in the phone app.
 */

const CALM_MS = 6_000;
/** The page's own icon (the web port's files). */
const ICON = { uri: '/icons/icon-192.png' };

const turnOn = (app: WebApp): Promise<void> =>
  app.pushOn(prefs()).then(
    (state) => void (state === 'on' ? store.toast({ text: 'Notifications are on', tone: 'ok' }) : undefined),
    (err: unknown) => store.toast({ text: err instanceof Error ? err.message : 'Notifications didn’t turn on.', tone: 'error' }),
  );

export function WebAppOffer({ needs }: { readonly needs: number }) {
  const app = webApp();
  const [offer, setOffer] = useState<'install' | 'notify'>();
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => void app?.suggest().then(setOffer, () => undefined), CALM_MS);
    return () => clearTimeout(timer);
  }, [app]);
  useEffect(() => app?.badge(needs), [app, needs]);
  if (!app) return null;
  const done = (): void => {
    if (offer) app.offered(offer);
    setOffer(undefined);
  };
  return (
    <>
      {offer ? (
        <Card style={{ marginHorizontal: 16, marginTop: 18, padding: 14, gap: 14 }}>
          <View style={{ flexDirection: 'row', gap: 12, alignItems: 'center' }}>
            <Image source={ICON} style={{ width: 44, height: 44 }} />
            <View style={{ flex: 1, gap: 2 }}>
              <T v="heading">{offer === 'notify' ? NOTIFY_TITLE : INSTALL_TITLE}</T>
              <T v="caption">{offer === 'notify' ? NOTIFY_WHY : INSTALL_WHY}</T>
            </View>
          </View>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button quiet flex={1} label="Not Now" onPress={done} />
            <Button flex={1} label={offer === 'notify' ? 'Turn On' : 'Add'} onPress={() => (done(), offer === 'notify' ? void turnOn(app) : setSheet(true))} />
          </View>
        </Card>
      ) : null}
      <InstallSheet visible={sheet} onClose={() => setSheet(false)} />
    </>
  );
}

/** Settings' row, until it runs from the Home Screen. */
export function InstallRow() {
  const [open, setOpen] = useState(false);
  if (!webApp() || webApp()!.standalone) return null;
  return (
    <>
      <Row Icon={SquarePlus} tone="lavender" label="Add to Home Screen" sub="Beluga as an app, with no browser around it" onPress={() => setOpen(true)} />
      <InstallSheet visible={open} onClose={() => setOpen(false)} />
    </>
  );
}

export function InstallSheet({ visible, onClose }: { readonly visible: boolean; readonly onClose: () => void }) {
  const app = webApp();
  const [anyway, setAnyway] = useState(!app?.moves);
  const [way, setWay] = useState(app?.way());
  const look = useCallback(() => setWay(app?.way()), [app]);
  useEffect(() => {
    if (!app || !visible) return;
    app.offered('install');
    installShows();
    look();
    document.addEventListener(INSTALL_CHANGED, look);
    return () => document.removeEventListener(INSTALL_CHANGED, look);
  }, [app, visible, look]);
  if (!app) return null;
  return (
    <Sheet visible={visible} onDismiss={onClose} window>
      <View style={{ paddingHorizontal: 22, paddingTop: 6, paddingBottom: 10, gap: 22 }}>
        <View style={{ alignItems: 'center', gap: 6 }}>
          <Image source={ICON} style={{ width: 64, height: 64, marginBottom: 6 }} />
          <T v="title" style={{ textAlign: 'center', fontSize: 20, lineHeight: 26 }}>
            {anyway ? INSTALL_TITLE : MOVES_TITLE}
          </T>
          <T v="callout" style={{ textAlign: 'center', maxWidth: 320 }}>
            {anyway ? INSTALL_WHY : MOVES_WHY}
          </T>
        </View>
        {anyway && way && way !== 'prompt' ? (
          <View style={{ gap: 16, paddingHorizontal: 6 }}>
            {INSTALL_STEPS[way].map((step) => (
              <View key={step.sign} style={{ flexDirection: 'row', gap: 14, alignItems: 'center' }}>
                <Sign sign={step.sign} />
                <T v="body" style={{ flex: 1 }}>
                  {step.text}
                </T>
              </View>
            ))}
          </View>
        ) : null}
        <View style={{ gap: 8 }}>
          {anyway && way === 'prompt' ? <Button label="Install" onPress={() => void app.install().then((yes) => (yes ? onClose() : undefined))} /> : <Button quiet={anyway} label="Got It" onPress={onClose} />}
          {anyway ? null : <Button quiet label="Add Anyway" onPress={() => setAnyway(true)} />}
        </View>
        {anyway ? (
          <T v="caption" style={{ textAlign: 'center' }}>
            {APP_ONLY}{' '}
            <T v="caption" c={color.info} accessibilityRole="link" onPress={() => void Linking.openURL(APP_URL)}>
              Get the app
            </T>
          </T>
        ) : null}
      </View>
    </Sheet>
  );
}

function Sign({ sign }: { readonly sign: InstallStep['sign'] }) {
  return (
    <Svg width={24} height={24} viewBox="0 0 24 24" fill="none" stroke={color.info} strokeWidth={sign === 'menu' ? 2.6 : 1.6} strokeLinecap="round" strokeLinejoin="round">
      <Path d={INSTALL_SIGNS[sign]} />
    </Svg>
  );
}
