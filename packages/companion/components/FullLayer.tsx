import { Camera } from 'expo-camera';
import * as Clipboard from 'expo-clipboard';
import { StatusBar } from 'expo-status-bar';
import { Lock } from 'lucide-react-native';
import { type ComponentType, type Ref, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Linking, Platform, Pressable, StyleSheet, View } from 'react-native';
import { KeyboardEvents, KeyboardProvider } from 'react-native-keyboard-controller';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView, type WebViewMessageEvent, type WebViewProps } from 'react-native-webview';
import { useScheme } from '../lib/appearance';
import { askBack, type FullState, leaveFull, onToPage, pageLoads, pageLook, pageReady, fullPort, keepFullPort, setWarmed, tellCamera, unlockFull, useFull, useFullAllowed, warmed } from '../lib/full';
import { saveData, saveFromFull } from '../lib/full-save';
import { useLink } from '../lib/hooks';
import { store } from '../lib/store';
import { color } from '../lib/theme';
import { Toasts } from './Screen';
import { Button, haptic, T } from './ui';

// Its class's props are `WebViewProps & P` with P = undefined, which TypeScript reads as never.
const Web = WebView as unknown as ComponentType<WebViewProps & { ref?: Ref<WebView> }>;

/** What the page says (packages/mac/src/lib/phone-app.ts). */
type FromPage =
  | { readonly t: 'ready' }
  | { readonly t: 'look'; readonly bg: string; readonly dark: boolean }
  | { readonly t: 'companion' }
  | { readonly t: 'open'; readonly url: string }
  | { readonly t: 'camera' }
  | { readonly t: 'copy'; readonly text: string }
  | { readonly t: 'haptic'; readonly kind?: 'tap' | 'ok' | 'warn' }
  | { readonly t: 'save'; readonly url: string; readonly name: string }
  | { readonly t: 'data'; readonly name: string; readonly b64: string }
  | { readonly t: 'warm'; readonly files: number; readonly failed: number };

/** Links out of Beluga open in the phone's own apps, and only these kinds do. */
const OUTSIDE = /^(https?|mailto|tel|sms|geo):/i;
function openOutside(url: string): void {
  if (OUTSIDE.test(url)) void Linking.openURL(url).catch(() => store.toast({ text: 'No app here opens that link', tone: 'info' }));
}

/**
 * Full Beluga's web view, over the whole app (app/_layout.tsx) and there from its first opening on: hidden while
 * Companion shows, so coming back is at once. Its page is the computer's own, from this phone's loopback
 * (src/companion/full-proxy.ts); nothing else loads in it.
 */
export function FullLayer() {
  const full = useFull();
  return (
    <>
      {full.mounted && full.origin && full.entry ? (
        <View style={[StyleSheet.absoluteFill, full.shown ? null : styles.away]} pointerEvents={full.shown ? 'auto' : 'none'} accessibilityElementsHidden={!full.shown} importantForAccessibility={full.shown ? 'auto' : 'no-hide-descendants'}>
          <SafeAreaProvider>
            <KeyboardProvider>
              <Page full={full} origin={full.origin} entry={full.entry} />
            </KeyboardProvider>
            {/* A word said over it (saved, no app for a link). Not in a provider of its own: on Android that one takes every touch. */}
            {full.shown ? <Toasts /> : null}
          </SafeAreaProvider>
        </View>
      ) : null}
      <Warm />
    </>
  );
}

function Page({ full, origin, entry }: { readonly full: FullState; readonly origin: string; readonly entry: string }) {
  const web = useRef<WebView>(null);
  const insets = useSafeAreaInsets();
  const scheme = useScheme();
  const keyboard = useKeyboardHeight();
  const dark = full.dark ?? scheme === 'dark';
  const bg = full.bg ?? color.bg;

  useEffect(() => onToPage((m) => web.current?.injectJavaScript(`window.belugaPhone&&window.belugaPhone(${JSON.stringify(m).replaceAll('<', '\\u003c')});true;`)), []);
  // The phone's Back goes back inside the page; it says when there's nothing left to go back to.
  useEffect(() => {
    if (!full.shown) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => (full.ready && !full.locked ? askBack() : leaveFull(), true));
    return () => sub.remove();
  }, [full.shown, full.ready, full.locked]);
  useEffect(() => {
    if (full.shown && full.locked) void unlockFull();
  }, [full.shown, full.locked]);

  const hear = (e: WebViewMessageEvent): void => {
    // Only Beluga's own page speaks here (nothing else loads, and a frame inside it isn't it). Android names the
    // sender by its origin alone, iOS by its whole address.
    const from = e.nativeEvent.url;
    if (from !== origin && !from.startsWith(`${origin}/`)) return;
    let m: FromPage;
    try {
      m = JSON.parse(e.nativeEvent.data) as FromPage;
    } catch {
      return;
    }
    switch (m.t) {
      case 'ready':
        return pageReady();
      case 'look':
        return /^(#[0-9a-f]{3,8}|rgba?\([\d., /%]+\))$/i.test(m.bg) ? pageLook(m.bg, m.dark === true) : undefined;
      case 'companion':
        return leaveFull();
      case 'open':
        return openOutside(String(m.url));
      case 'camera':
        return void Camera.requestCameraPermissionsAsync().then((p) => tellCamera(p.granted), () => tellCamera(false));
      case 'copy':
        return void Clipboard.setStringAsync(String(m.text));
      case 'haptic':
        return m.kind === 'ok' ? haptic.success() : m.kind === 'warn' ? haptic.warn() : haptic.tap();
      case 'save':
        return void saveFromFull(origin, entry, String(m.url), String(m.name));
      case 'data':
        return void saveData(String(m.name), String(m.b64));
      default:
        return;
    }
  };

  return (
    // Its own bars' colour around it. The keyboard takes its height off the page once, as it starts to come, so the page lays itself out one time.
    <View style={{ flex: 1, backgroundColor: bg, paddingTop: insets.top, paddingBottom: keyboard > 0 ? keyboard : insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }}>
      {full.shown ? <StatusBar style={dark ? 'light' : 'dark'} /> : null}
      {/* Locked: nothing under the lock can be read out or reached by a keyboard. */}
      <View style={{ flex: 1 }} pointerEvents={full.locked ? 'none' : 'auto'} accessibilityElementsHidden={full.locked} importantForAccessibility={full.locked ? 'no-hide-descendants' : 'auto'}>
      <Web
        ref={web}
        source={{ uri: `${origin}${entry}` }}
        // Everything comes to the question below: an address outside this list would be opened in the phone's apps unasked.
        originWhitelist={['*']}
        style={{ flex: 1, backgroundColor: bg }}
        containerStyle={{ flex: 1 }}
        onMessage={hear}
        onShouldStartLoadWithRequest={(r) => {
          if (r.url.startsWith(`${origin}/`) || r.url.startsWith('about:') || r.url.startsWith('blob:')) return true;
          if (r.isTopFrame !== false) openOutside(r.url);
          return false;
        }}
        onError={() => pageLoads(false)}
        onHttpError={(e) => (e.nativeEvent.url === `${origin}/` || e.nativeEvent.url === `${origin}${entry}` ? pageLoads(false) : undefined)}
        // Android kills a web view's process when it's short of memory: it starts again, rather than staying blank.
        onRenderProcessGone={() => web.current?.reload()}
        onContentProcessDidTerminate={() => web.current?.reload()}
        setSupportMultipleWindows={false}
        javaScriptEnabled
        domStorageEnabled
        cacheEnabled
        allowFileAccess={false}
        allowsLinkPreview={false}
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        mediaCapturePermissionGrantType="grantIfSameHostElsePrompt"
        keyboardDisplayRequiresUserAction={false}
        hideKeyboardAccessoryView
        overScrollMode="never"
        bounces={false}
        setBuiltInZoomControls={false}
        textZoom={100}
        webviewDebuggingEnabled={__DEV__ || TRIAL}
      />
      </View>
      {full.ready && !full.locked ? null : (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: bg, alignItems: 'center', justifyContent: 'center', gap: 14 }]}>
          {full.locked ? (
            <Pressable accessibilityRole="button" accessibilityLabel="Unlock Full Beluga" onPress={() => void unlockFull()} style={{ alignItems: 'center', gap: 14, padding: 24 }}>
              <Lock size={26} color={color.text2} />
              <T v="body">Tap to unlock</T>
            </Pressable>
          ) : full.failed ? (
            <Failed again={() => (pageLoads(true), web.current?.reload())} />
          ) : (
            <Opening />
          )}
          <Pressable accessibilityRole="button" onPress={leaveFull} style={{ padding: 12 }}>
            <T v="callout" c={color.text3}>
              Back to Companion
            </T>
          </Pressable>
        </View>
      )}
    </View>
  );
}

/** A build to try it with (app.config's `trial`): its web view can be measured from a computer. */
const TRIAL = process.env.EXPO_PUBLIC_BELUGA_TRIAL === '1';

function Opening() {
  const link = useLink();
  const w = store.words();
  return (
    <>
      <ActivityIndicator color={color.text3} />
      <T v="body" c={color.text2}>
        {link.phase === 'open' ? 'Opening Beluga…' : `Reaching ${w.your}…`}
      </T>
    </>
  );
}

function Failed({ again }: { readonly again: () => void }) {
  return (
    <>
      <T v="body" c={color.text2}>
        Beluga didn’t open.
      </T>
      <Button label="Try Again" onPress={again} />
    </>
  );
}

/** How much of the screen the keyboard takes, known as it starts to move. */
function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const on = KeyboardEvents.addListener('keyboardWillShow', (e) => setHeight(e.height));
    const off = KeyboardEvents.addListener('keyboardWillHide', () => setHeight(0));
    return () => {
      on.remove();
      off.remove();
    };
  }, []);
  return height;
}

/** Once it's allowed: the files the page loads with are fetched into the web view's store, so the first opening is quick too. */
function Warm() {
  const full = useFull();
  const link = useLink();
  const allowed = useFullAllowed();
  const version = link.mac?.version;
  const [at, setAt] = useState<{ uri: string; origin: string }>();
  const wanted = Platform.OS !== 'web' && !full.mounted && link.phase === 'open' && allowed === 'on' && !warmed(version);
  useEffect(() => {
    if (!wanted) return setAt(undefined);
    let gone = false;
    // After the app has settled: what you look at comes first.
    const timer = setTimeout(() => void store.fullBase(fullPort()).then((b) => (keepFullPort(b.port), !gone && setAt({ uri: `${b.origin}${b.entry}/warm`, origin: b.origin })), () => undefined), 4_000);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [wanted]);
  if (!wanted || !at) return null;
  return (
    <View style={styles.hidden} pointerEvents="none">
      <Web
        source={{ uri: at.uri }}
        originWhitelist={['*']}
        onShouldStartLoadWithRequest={(r) => r.url.startsWith(`${at.origin}/`)}
        cacheEnabled
        javaScriptEnabled
        onMessage={(e: WebViewMessageEvent) => {
          try {
            const m = JSON.parse(e.nativeEvent.data) as FromPage;
            if (m.t !== 'warm') return;
            if (!m.failed && version) setWarmed(version);
            setAt(undefined);
          } catch {
            // not ours
          }
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  // Clear rather than gone or moved away: it keeps its size and its place, and Android doesn't draw it. A web view
  // moved off the screen gives up what it has drawn, and draws it all again when it's back.
  away: { opacity: 0 },
  hidden: { position: 'absolute', width: 1, height: 1, opacity: 0 },
});
