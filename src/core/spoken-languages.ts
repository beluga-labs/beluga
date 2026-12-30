import path from 'node:path';
import { languageCode, likelyLanguages } from '../shared/claude-voice.js';
import { execFile } from './proc.js';

/**
 * The languages the person at this computer may speak: the ones it's set up for, and its keyboards'.
 * A window only learns the display language (WebView2 and WebKit list just that one or two), and
 * someone who speaks Turkish often has Windows in English. Each reader takes what the system prints.
 */

/** A Windows language id's low ten bits are its language (0x041f, Turkish as in Turkey: 0x1f). */
const WINDOWS_LANGUAGES: Readonly<Record<number, string>> = {
  0x04: 'zh', 0x05: 'cs', 0x06: 'da', 0x07: 'de', 0x08: 'el', 0x09: 'en', 0x0a: 'es', 0x0c: 'fr', 0x10: 'it', 0x11: 'ja', 0x12: 'ko',
  0x13: 'nl', 0x14: 'no', 0x15: 'pl', 0x16: 'pt', 0x19: 'ru', 0x1d: 'sv', 0x1f: 'tr', 0x21: 'id', 0x22: 'uk', 0x39: 'hi',
};

/** `reg query` of the languages in Windows' settings ("en-US\0tr") and of the keyboards (0000041f). */
export function windowsLanguages(profile: string, keyboards: string): string[] {
  const listed = /\bREG_MULTI_SZ\s+(.+)/.exec(profile)?.[1]?.trim().split('\\0') ?? [];
  const typed = [...keyboards.matchAll(/\bREG_SZ\s+([0-9a-f]{8})\b/gi)].map((m) => WINDOWS_LANGUAGES[parseInt(m[1]!, 16) & 0x3ff] ?? '');
  return likelyLanguages([...listed, ...typed]);
}

/** `defaults read` of the Mac's languages ("tr-TR") and of its keyboards, which have only a name ("Turkish-QWERTY-PC"). */
export function macLanguages(languages: string, keyboards: string): string[] {
  const listed = [...languages.matchAll(/^\s*"?([A-Za-z]{2,3}(?:[-_]\w+)*)"?,?\s*$/gm)].map((m) => m[1]!);
  const english = new Intl.DisplayNames(['en'], { type: 'language' });
  const names = new Map(Object.values(WINDOWS_LANGUAGES).map((code) => [code === 'no' ? 'Norwegian' : english.of(code), code]));
  const typed = [...keyboards.matchAll(/"KeyboardLayout Name"\s*=\s*"?([A-Za-z]+)/g)].map((m) => names.get(m[1]!) ?? '');
  return likelyLanguages([...listed, ...typed]);
}

/** Linux: the languages and formats of the session (English words with Turkish dates is somebody who may speak either). */
export function linuxLanguages(env: Readonly<Record<string, string | undefined>>): string[] {
  const set = [...(env.LANGUAGE ?? '').split(':'), env.LC_ALL, env.LC_MESSAGES, env.LANG, env.LC_CTYPE, env.LC_TIME];
  return likelyLanguages(set.filter((l): l is string => Boolean(l) && languageCode(l!) !== 'c'));
}

/** '' when it can't be read: what the window knows is used then. */
const read = (file: string, args: readonly string[]): Promise<string> =>
  new Promise((resolve) => {
    execFile(file, [...args], { windowsHide: true, timeout: 5_000 }, (_err, stdout) => resolve(String(stdout ?? '')));
  });

/** This computer's languages, the likeliest first. Never throws. */
export async function spokenLanguages(platform: NodeJS.Platform = process.platform): Promise<string[]> {
  if (platform === 'darwin') return macLanguages(...(await Promise.all([read('/usr/bin/defaults', ['read', '-g', 'AppleLanguages']), read('/usr/bin/defaults', ['read', 'com.apple.HIToolbox', 'AppleEnabledInputSources'])])));
  if (platform !== 'win32') return linuxLanguages(process.env);
  const reg = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'reg.exe');
  return windowsLanguages(...(await Promise.all([read(reg, ['query', 'HKCU\\Control Panel\\International\\User Profile', '/v', 'Languages']), read(reg, ['query', 'HKCU\\Keyboard Layout\\Preload'])])));
}
