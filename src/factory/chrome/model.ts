import { createHash } from 'node:crypto';
import path from 'node:path';
import type { HomeOwner, MemberHome } from '../member-home.js';

/** A Chrome of one's own on a factory, as plain data: its names, arguments and files, and how many fit. No I/O. */

export const EXTENSION = 'fcoeoabgfenejglbffodgkkbkcdhcgfn';
/** What installs the Claude extension in every Chrome of this computer, with no click (written by Set Up, as the administrator). */
export const POLICY_FILE = '/etc/opt/chrome/policies/managed/beluga-claude.json';
export const POLICY = JSON.stringify({ ExtensionInstallForcelist: [`${EXTENSION};https://clients2.google.com/service/update2/crx`] });

/** Google's own package only: Ubuntu's Chromium is a snap, which can't open a hidden folder. */
export const BROWSERS = ['google-chrome-stable', 'google-chrome'] as const;
/** Small window managers, so its windows have a title and dialogs can be moved. */
export const MANAGERS = ['openbox', 'xfwm4', 'fluxbox', 'metacity', 'twm'] as const;

/** One owner's name where a name is seen on the computer: never their id. */
export const tagOf = (owner: HomeOwner): string => `beluga-${createHash('sha256').update(`chrome ${owner}`).digest('hex').slice(0, 16)}`;

/** Where Claude's extension of this owner's Chrome keeps its socket: Claude Code names the folder after USER, which only its helper is given. */
export const socketsOf = (owner: HomeOwner): string => path.join('/tmp', `claude-mcp-browser-bridge-${tagOf(owner)}`);

/** No address opens by itself but what was open before; its keys are kept in its own folder. Its sandbox stays on. */
export const chromeArgs = (profile: string): string[] => [`--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--password-store=basic', '--restore-last-session', '--start-maximized'];

const quoted = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** The helper Chrome starts for the extension, and the file that names it: both in the owner's home. */
export function helperFiles(home: Pick<MemberHome, 'dir' | 'chrome' | 'owner'>, claude: string): ReadonlyArray<{ readonly file: string; readonly text: string; readonly mode: number }> {
  const script = path.join(home.dir, 'chrome-helper');
  return [
    { file: script, mode: 0o700, text: `#!/bin/sh\n# Made by Beluga at each start.\nUSER=${tagOf(home.owner)} exec ${quoted(claude)} --chrome-native-host\n` },
    {
      file: path.join(home.chrome, 'NativeMessagingHosts', 'com.anthropic.claude_code_browser_extension.json'),
      mode: 0o600,
      text: JSON.stringify({ name: 'com.anthropic.claude_code_browser_extension', description: 'Claude Code Browser Extension Native Host', path: script, type: 'stdio', allowed_origins: [`chrome-extension://${EXTENSION}/`] }),
    },
  ];
}

/** Its environment: nothing of Beluga's own (keys, tokens), and a home of its own, so what it downloads is its owner's. */
export const chromeEnv = (from: NodeJS.ProcessEnv, home: string, display: string): Record<string, string> => ({
  ...Object.fromEntries(['PATH', 'LANG', 'LC_ALL', 'TZ'].flatMap((k) => (from[k] ? [[k, from[k]!]] : []))),
  HOME: home,
  DISPLAY: display,
  XDG_SESSION_TYPE: 'x11',
});

/** What one takes with a few pages open. */
const EACH_BYTES = 1.2 * 1024 ** 3;
/** How many run at once: a quarter of the memory at most, and always one. */
export const mostAtOnce = (totalBytes: number): number => Math.max(1, Math.floor(totalBytes / 4 / EACH_BYTES));
