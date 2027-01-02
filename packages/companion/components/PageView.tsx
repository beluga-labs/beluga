import { createElement } from 'react';
import { Linking, Platform } from 'react-native';
import { WebView, type WebViewNavigation } from 'react-native-webview';
import { quietHtml } from '../../../src/shared/typed-cells';

/**
 * A web page or an SVG an agent made (`html`), or on an iPhone a PDF (`uri`, a file on the phone):
 * nothing in it may run or load (its policy first, and no JavaScript), and a link it holds opens in
 * the browser.
 */
export function PageView({ name, html, svg, uri }: { readonly name: string; readonly html?: string; readonly svg?: string; readonly uri?: string }) {
  const body = svg !== undefined ? `<body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#fff"><img style="max-width:100%" src="data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}"></body>` : `<meta name="viewport" content="width=device-width, initial-scale=1">${html}`;
  const page = uri ? undefined : quietHtml(body);
  // The page itself never goes anywhere.
  const stay = (nav: WebViewNavigation): boolean => {
    if (nav.url.startsWith('about:') || nav.url.startsWith('data:')) return true;
    if (/^https?:\/\//i.test(nav.url)) void Linking.openURL(nav.url);
    return false;
  };
  // The web build (the demo, screenshots): a frame that runs and loads nothing.
  if (Platform.OS === 'web') return createElement('iframe', { srcDoc: page, sandbox: '', title: name, style: { flex: 1, border: 0, width: '100%', height: '100%', background: '#fff' } });
  return (
    <WebView
      style={{ flex: 1, backgroundColor: '#fff' }}
      originWhitelist={['about:*', 'data:*', 'file://*']}
      source={uri ? { uri } : { html: page! }}
      javaScriptEnabled={false}
      domStorageEnabled={false}
      allowFileAccess={Boolean(uri)}
      allowsLinkPreview={false}
      setSupportMultipleWindows={false}
      onShouldStartLoadWithRequest={uri ? undefined : stay}
      accessibilityLabel={name}
    />
  );
}
