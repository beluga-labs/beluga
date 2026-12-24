/**
 * A command as a person must read it before a yes covers it (Approval.whole): every line break shows
 * (↵), and characters that draw nothing or turn the text around show as their code, so no part of it
 * is out of sight. For showing only, never for running. Browser-safe.
 */
export const exactText = (text: string): string =>
  text
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0f\ufeff\uffa0]/g, (c) => `\\u{${c.charCodeAt(0).toString(16)}}`)
    .replace(/\n/g, '↵\n');
