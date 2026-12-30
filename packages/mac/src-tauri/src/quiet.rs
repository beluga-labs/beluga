//! Every program this app starts goes through here (clippy.toml refuses the others). The app has no
//! console, so on Windows a console program it starts, like the bundled Node, gets a window of its
//! own: a terminal that opened and closed each time Settings asked for the device lock (BLG-1935).

use std::ffi::OsStr;
use std::process::Command;

/// Windows: a console program gets a console without a window. It changes nothing for one with a
/// window of its own (Explorer).
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// A command that opens no terminal window.
#[allow(clippy::disallowed_methods)]
pub fn command(program: impl AsRef<OsStr>) -> Command {
    #[cfg_attr(not(windows), allow(unused_mut))]
    let mut c = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(CREATE_NO_WINDOW);
    }
    c
}
