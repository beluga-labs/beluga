//! What each key types on the keyboard layout you use now (macOS).

use std::ffi::c_void;

type Ref = *const c_void;

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRelease(cf: Ref);
    fn CFDataGetBytePtr(data: Ref) -> *const u8;
}
#[link(name = "Carbon", kind = "framework")]
extern "C" {
    static kTISPropertyUnicodeKeyLayoutData: Ref;
    fn TISCopyCurrentKeyboardLayoutInputSource() -> Ref;
    fn TISGetInputSourceProperty(source: Ref, key: Ref) -> Ref;
    fn LMGetKbdType() -> u8;
    fn UCKeyTranslate(
        layout: *const u8,
        key: u16,
        action: u16,
        modifiers: u32,
        keyboard: u32,
        options: u32,
        dead: *mut u32,
        most: usize,
        length: *mut usize,
        text: *mut u16,
    ) -> i32;
}

/// UCKeyTranslate's modifiers.
pub const PLAIN: u32 = 0;
pub const WITH_COMMAND: u32 = 1;
pub const WITH_SHIFT: u32 = 2;

/// The layout in use. Made and used on the main thread only.
pub struct Layout {
    source: Ref,
    data: *const u8,
    keyboard: u32,
}

impl Layout {
    pub fn now() -> Option<Self> {
        // SAFETY: the source is ours, released when this is dropped; its data lives as long as it does.
        unsafe {
            let source = TISCopyCurrentKeyboardLayoutInputSource();
            if source.is_null() {
                return None;
            }
            let data = TISGetInputSourceProperty(source, kTISPropertyUnicodeKeyLayoutData);
            if data.is_null() {
                CFRelease(source);
                return None;
            }
            Some(Self {
                source,
                data: CFDataGetBytePtr(data),
                keyboard: u32::from(LMGetKbdType()),
            })
        }
    }

    /// The one character this key types.
    pub fn typed(&self, key: u16, modifiers: u32) -> Option<char> {
        /// A key going down, no dead keys.
        const DOWN: u16 = 0;
        const NO_DEAD_KEYS: u32 = 1;
        let (mut dead, mut length, mut text) = (0u32, 0usize, [0u16; 4]);
        // SAFETY: the layout's data is live, and `text` is as long as it's told.
        let done = unsafe {
            UCKeyTranslate(
                self.data,
                key,
                DOWN,
                modifiers,
                self.keyboard,
                NO_DEAD_KEYS,
                &mut dead,
                text.len(),
                &mut length,
                text.as_mut_ptr(),
            )
        };
        if done != 0 {
            return None;
        }
        let mut chars = char::decode_utf16(text.get(..length)?.iter().copied());
        match (chars.next(), chars.next()) {
            (Some(Ok(c)), None) if !c.is_control() => Some(c),
            _ => None,
        }
    }
}

impl Drop for Layout {
    fn drop(&mut self) {
        // SAFETY: our own reference, released once.
        unsafe { CFRelease(self.source) }
    }
}
