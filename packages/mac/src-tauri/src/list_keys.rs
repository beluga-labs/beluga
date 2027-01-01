//! The keyboard while the voice pill shows your past dictations over another app: what you type
//! searches them, and every key they have in Beluga's window works here too (Return and esc are
//! voice_pill.rs's).
//!
//! The pill's window never takes the keyboard (your app would lose its text box, and the words their
//! place), so the keys are held for the whole computer, as Return is while it listens. Only while the
//! list is open: they go back when it closes, when you go to another app or field, and when the
//! page stops saying it's there. What you type goes to the pill's page and nowhere else.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Mutex, PoisonError};
use std::time::Duration;

use tauri::AppHandle;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

use crate::voice_pill::{put, tell};

/// Keys that aren't typing, and what the page hears.
const MOVES: [(&str, &str); 21] = [
    ("ArrowUp", "list:up"),
    ("ArrowDown", "list:down"),
    ("CommandOrControl+ArrowUp", "list:first"),
    ("CommandOrControl+ArrowDown", "list:last"),
    ("Home", "list:first"),
    ("End", "list:last"),
    ("PageUp", "list:page-up"),
    ("PageDown", "list:page-down"),
    ("Backspace", "list:erase"),
    ("CommandOrControl+Backspace", "list:delete"),
    ("CommandOrControl+Digit1", "list:nth:1"),
    ("CommandOrControl+Digit2", "list:nth:2"),
    ("CommandOrControl+Digit3", "list:nth:3"),
    ("CommandOrControl+Digit4", "list:nth:4"),
    ("CommandOrControl+Digit5", "list:nth:5"),
    ("CommandOrControl+Digit6", "list:nth:6"),
    ("CommandOrControl+Digit7", "list:nth:7"),
    ("CommandOrControl+Digit8", "list:nth:8"),
    ("CommandOrControl+Digit9", "list:nth:9"),
    // They would move the cursor in your text, and the words would go somewhere else.
    ("ArrowLeft", "list:stop"),
    ("ArrowRight", "list:stop"),
];
/// With ⌘, by the character: it's on another key on another layout (the comma on a Turkish one).
const COMMANDS: [(char, &str); 3] = [('c', "list:copy"), ('z', "list:undo"), (',', "list:settings")];
/// That key was let go: it stops repeating.
const STOP: &str = "list:stop";
/// Said before the character a key types.
const TYPED: &str = "list:type:";
/// How often it looks whether ⌘ is down (the rows show their numbers), and every so many of those, whether
/// you're still where you were.
const LOOKS_EVERY: Duration = Duration::from_millis(50);
const SPOT_EVERY: u32 = 8;

/// The keys that type: their name, a Mac's key code, Windows' key code, and what they type in English.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const KEYS: [(&str, u16, u32, char); 47] = [
    ("KeyA", 0, 0x41, 'a'),
    ("KeyB", 11, 0x42, 'b'),
    ("KeyC", 8, 0x43, 'c'),
    ("KeyD", 2, 0x44, 'd'),
    ("KeyE", 14, 0x45, 'e'),
    ("KeyF", 3, 0x46, 'f'),
    ("KeyG", 5, 0x47, 'g'),
    ("KeyH", 4, 0x48, 'h'),
    ("KeyI", 34, 0x49, 'i'),
    ("KeyJ", 38, 0x4A, 'j'),
    ("KeyK", 40, 0x4B, 'k'),
    ("KeyL", 37, 0x4C, 'l'),
    ("KeyM", 46, 0x4D, 'm'),
    ("KeyN", 45, 0x4E, 'n'),
    ("KeyO", 31, 0x4F, 'o'),
    ("KeyP", 35, 0x50, 'p'),
    ("KeyQ", 12, 0x51, 'q'),
    ("KeyR", 15, 0x52, 'r'),
    ("KeyS", 1, 0x53, 's'),
    ("KeyT", 17, 0x54, 't'),
    ("KeyU", 32, 0x55, 'u'),
    ("KeyV", 9, 0x56, 'v'),
    ("KeyW", 13, 0x57, 'w'),
    ("KeyX", 7, 0x58, 'x'),
    ("KeyY", 16, 0x59, 'y'),
    ("KeyZ", 6, 0x5A, 'z'),
    ("Digit0", 29, 0x30, '0'),
    ("Digit1", 18, 0x31, '1'),
    ("Digit2", 19, 0x32, '2'),
    ("Digit3", 20, 0x33, '3'),
    ("Digit4", 21, 0x34, '4'),
    ("Digit5", 23, 0x35, '5'),
    ("Digit6", 22, 0x36, '6'),
    ("Digit7", 26, 0x37, '7'),
    ("Digit8", 28, 0x38, '8'),
    ("Digit9", 25, 0x39, '9'),
    ("Minus", 27, 0xBD, '-'),
    ("Equal", 24, 0xBB, '='),
    ("BracketLeft", 33, 0xDB, '['),
    ("BracketRight", 30, 0xDD, ']'),
    ("Backslash", 42, 0xDC, '\\'),
    ("Semicolon", 41, 0xBA, ';'),
    ("Quote", 39, 0xDE, '\''),
    ("Comma", 43, 0xBC, ','),
    ("Period", 47, 0xBE, '.'),
    ("Slash", 44, 0xBF, '/'),
    ("Backquote", 50, 0xC0, '`'),
];

/// Counts each time the keys were taken or given back: odd while they're wanted.
static TURN: AtomicU64 = AtomicU64::new(0);
/// The keys held now.
static HELD: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// The key that types this with ⌘ down. Windows' key codes follow the layout by themselves.
fn command_key(c: char) -> Option<&'static str> {
    #[cfg(target_os = "macos")]
    if let Some(layout) = crate::keyboard_layout::Layout::now() {
        let with_command = crate::keyboard_layout::WITH_COMMAND;
        if let Some(key) = KEYS.iter().find(|k| layout.typed(k.1, with_command) == Some(c)) {
            return Some(key.0);
        }
    }
    KEYS.iter().find(|k| k.3 == c).map(|k| k.0)
}

/// Each shortcut that types, with its character on your layout now.
#[cfg(target_os = "macos")]
fn typing() -> HashMap<String, char> {
    use crate::keyboard_layout::{Layout, PLAIN, WITH_SHIFT};
    let Some(layout) = Layout::now() else {
        return in_english();
    };
    let typed = |(name, key, _, _): &(&str, u16, u32, char)| {
        [
            layout.typed(*key, PLAIN).map(|c| ((*name).to_owned(), c)),
            layout.typed(*key, WITH_SHIFT).map(|c| (format!("Shift+{name}"), c)),
        ]
    };
    with_space(KEYS.iter().flat_map(typed).flatten())
}
/// With Shift it's the same character: a search doesn't tell large letters from small ones.
#[cfg(windows)]
fn typing() -> HashMap<String, char> {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{MapVirtualKeyW, MAPVK_VK_TO_CHAR};
    with_space(KEYS.iter().flat_map(|(name, _, key, _)| {
        // SAFETY: only reads the layout. The top bit marks a dead key.
        let c = char::from_u32(unsafe { MapVirtualKeyW(*key, MAPVK_VK_TO_CHAR) } & 0xFFFF);
        both(name, c.filter(|c| !c.is_control()))
    }))
}
#[cfg(target_os = "linux")]
fn typing() -> HashMap<String, char> {
    in_english()
}
#[cfg(not(windows))]
fn in_english() -> HashMap<String, char> {
    with_space(KEYS.iter().flat_map(|(name, _, _, c)| both(name, Some(*c))))
}
fn both(name: &str, c: Option<char>) -> impl Iterator<Item = (String, char)> {
    let names = [name.to_owned(), format!("Shift+{name}")];
    names.into_iter().filter_map(move |n| c.map(|c| (n, c)))
}
fn with_space(keys: impl Iterator<Item = (String, char)>) -> HashMap<String, char> {
    keys.chain([("Space".to_owned(), ' '), ("Shift+Space".to_owned(), ' ')]).collect()
}

/// Take the keys, or give them back. Never on the main thread: it waits for it.
pub fn hold(app: &AppHandle, on: bool) {
    let turn = loop {
        let now = TURN.load(Ordering::SeqCst);
        if (now % 2 == 1) == on {
            // So already. Given back, but some still held: they go now.
            if on || held().is_empty() {
                return;
            }
            break now;
        }
        if TURN.compare_exchange(now, now + 1, Ordering::SeqCst, Ordering::SeqCst).is_ok() {
            break now + 1;
        }
    };
    let mut held = held();
    // Closed (or opened again) while it waited for its turn.
    if TURN.load(Ordering::SeqCst) != turn {
        return;
    }
    let keys = app.global_shortcut();
    for key in held.drain(..) {
        let _ = keys.unregister(key.as_str());
    }
    if !on {
        return;
    }
    let (say, hear) = mpsc::channel();
    let asked = app.run_on_main_thread(move || {
        let commands = COMMANDS
            .iter()
            .filter_map(|(c, says)| command_key(*c).map(|key| (format!("CommandOrControl+{key}"), *says)))
            .collect::<Vec<_>>();
        let _ = say.send((commands, typing()));
    });
    let (commands, typing) = asked
        .ok()
        .and_then(|()| hear.recv_timeout(Duration::from_secs(1)).ok())
        .unwrap_or_default();
    for (key, says) in MOVES.map(|(key, says)| (key.to_owned(), says)).into_iter().chain(commands) {
        let done = keys.on_shortcut(key.as_str(), move |app, _, event| {
            let pressed = event.state == ShortcutState::Pressed;
            tell(app, if pressed { says } else { STOP });
        });
        if done.is_ok() {
            held.push(key);
        }
    }
    for (key, c) in typing {
        // Given back meanwhile: that waits for this to end, so end it.
        if TURN.load(Ordering::SeqCst) != turn {
            break;
        }
        let says = format!("{TYPED}{c}");
        let done = keys.on_shortcut(key.as_str(), move |app, _, event| {
            if event.state == ShortcutState::Pressed {
                tell(app, &says);
            }
        });
        if done.is_ok() {
            held.push(key);
        }
    }
    drop(held);
    watch(app.clone(), turn);
}

fn held() -> std::sync::MutexGuard<'static, Vec<String>> {
    HELD.lock().unwrap_or_else(PoisonError::into_inner)
}

/// While the keys are held. You went to another app or field: what you type there is meant for it, so the list closes.
fn watch(app: AppHandle, turn: u64) {
    std::thread::spawn(move || {
        let began = put::spot();
        let mut before = put::spot();
        let mut command = false;
        for look in 1u32.. {
            std::thread::sleep(LOOKS_EVERY);
            if TURN.load(Ordering::SeqCst) != turn {
                return;
            }
            let down = put::command_held();
            if down != command {
                command = down;
                tell(&app, if down { "list:command" } else { "list:command-up" });
            }
            if look % SPOT_EVERY != 0 {
                continue;
            }
            let now = put::spot();
            // Seen twice in the new place: some apps name the same field anew each time they're asked.
            if !began.same(&now) && before.same(&now) {
                return tell(&app, "list:left");
            }
            before = now;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{with_space, KEYS};

    #[test]
    fn every_key_is_there_once() {
        let names: std::collections::HashSet<_> = KEYS.iter().map(|k| k.0).collect();
        let mac: std::collections::HashSet<_> = KEYS.iter().map(|k| k.1).collect();
        let windows: std::collections::HashSet<_> = KEYS.iter().map(|k| k.2).collect();
        assert_eq!((names.len(), mac.len(), windows.len()), (KEYS.len(), KEYS.len(), KEYS.len()));
        for (name, ..) in KEYS {
            assert!(name.parse::<tauri_plugin_global_shortcut::Shortcut>().is_ok(), "{name}");
        }
        assert_eq!(with_space(std::iter::empty()).len(), 2);
    }
}
