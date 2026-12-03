//! The microphone, the camera and the screen picker for Beluga's windows, on Windows.
//!
//! By default Tauri starts WebView2 with `--disable-features=msWebOOUI,msPdfOOUI,
//! msSmartScreenProtection`. msWebOOUI is the UI WebView2 draws itself, outside the page (Tauri
//! turned it off for Edge's text mini menu). With it off, Share Screen did nothing on Windows:
//! no "choose what to share" picker came up, and the microphone was left to a prompt that didn't
//! come up either. So every Beluga window starts WebView2 with `WEBVIEW2_ARGS`: the
//! same as Tauri's, with msWebOOUI on. All windows must pass the same arguments: WebView2 shares
//! one browser between them and won't make a window that asks for different ones.
//!
//! The microphone and the camera don't wait on a prompt at all: Beluga answers for its own page
//! (`install`), as macOS does once for the whole app on the Mac. Any other page, and any other
//! permission, is left to WebView2 as before. Windows' own switch (Settings › Privacy & security
//! › Microphone) still decides, as for every desktop app.

/// WebView2's arguments for every Beluga window: Tauri's own, with msWebOOUI left on (above).
/// tauri.windows.conf.json gives the main window the same (a test checks).
pub const WEBVIEW2_ARGS: &str = "--disable-features=msPdfOOUI,msSmartScreenProtection";

/// Whether a request comes from Beluga's own page: the built app (`tauri.localhost`) or the dev
/// server (`localhost:1420`, tauri.conf.json `devUrl`). Never any other address.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn own_page(uri: &str) -> bool {
    let Some(rest) = uri
        .strip_prefix("http://")
        .or_else(|| uri.strip_prefix("https://"))
    else {
        return false;
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    host == "tauri.localhost" || host == "localhost:1420"
}

#[cfg(windows)]
pub fn install(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_PERMISSION_KIND, COREWEBVIEW2_PERMISSION_KIND_CAMERA,
        COREWEBVIEW2_PERMISSION_KIND_MICROPHONE, COREWEBVIEW2_PERMISSION_STATE_ALLOW,
    };
    use webview2_com::{take_pwstr, PermissionRequestedEventHandler};
    use windows_core::PWSTR;

    let _ = window.with_webview(move |webview| {
        // SAFETY: with_webview runs this on the main thread with the window's live WebView2.
        let Ok(core) = (unsafe { webview.controller().CoreWebView2() }) else {
            return;
        };
        let handler = PermissionRequestedEventHandler::create(Box::new(|_, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
            let mut uri = PWSTR::null();
            // SAFETY: `args` is this event's own, and the string is freed by take_pwstr.
            // An error here is never returned: WebView2 would then skip the handlers after this one.
            let read = unsafe {
                args.PermissionKind(&mut kind)
                    .and_then(|_| args.Uri(&mut uri))
            };
            if read.is_err() {
                return Ok(());
            }
            let uri = take_pwstr(uri);
            let media = kind == COREWEBVIEW2_PERMISSION_KIND_MICROPHONE
                || kind == COREWEBVIEW2_PERMISSION_KIND_CAMERA;
            if media && own_page(&uri) {
                // SAFETY: as above.
                let _ = unsafe { args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW) };
            }
            Ok(())
        }));
        let mut token = 0i64;
        // SAFETY: `core` is live; the handler stays for the webview's life.
        let _ = unsafe { core.add_PermissionRequested(&handler, &mut token) };
    });
}

#[cfg(test)]
mod tests {
    use super::{own_page, WEBVIEW2_ARGS};

    #[test]
    fn main_window_starts_webview2_like_the_others() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.windows.conf.json")).unwrap();
        let main = &config["app"]["windows"][0];
        assert_eq!(main["label"], "main");
        assert_eq!(main["additionalBrowserArgs"], WEBVIEW2_ARGS);
        assert!(!WEBVIEW2_ARGS.contains("msWebOOUI"));
    }

    #[test]
    fn allows_only_belugas_own_page() {
        assert!(own_page("http://tauri.localhost/"));
        assert!(own_page("https://tauri.localhost/index.html#/call"));
        assert!(own_page("http://localhost:1420/"));
        assert!(!own_page("http://tauri.localhost.evil.com/"));
        assert!(!own_page("http://evil.com/?tauri.localhost"));
        assert!(!own_page("http://localhost:3000/"));
        assert!(!own_page("tauri.localhost"));
        assert!(!own_page(""));
    }
}
