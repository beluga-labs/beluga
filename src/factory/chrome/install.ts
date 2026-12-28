import { overSsh } from '../../machines/factory-repair.js';
import { BROWSERS, MANAGERS, POLICY, POLICY_FILE } from './model.js';

/**
 * What Set Up runs on a factory for its Chromes (install.ts, the `chrome` tool): Google Chrome from
 * Google's own package, a screen that needs no monitor (TigerVNC's Xvnc), a small window manager, fonts,
 * and the rule that puts the Claude extension in. One fixed script, run as the administrator: nothing
 * anybody types is part of it. Running it again changes nothing that is there.
 */

const POLICY_DIR = POLICY_FILE.slice(0, POLICY_FILE.lastIndexOf('/'));
/** The rule is the last thing written: with it there, all of it is. */
const RULE = `mkdir -p ${POLICY_DIR} && printf "%s\\n" "${POLICY.replace(/"/g, '\\"')}" > ${POLICY_FILE} && chmod 644 ${POLICY_FILE}`;
const SITE = 'https://dl.google.com/linux/direct';

const APT = [
  'set -e',
  'export DEBIAN_FRONTEND=noninteractive',
  'apt-get update -q',
  'apt-get install -y -q --no-install-recommends ca-certificates curl tigervnc-standalone-server tigervnc-tools openbox fonts-liberation fonts-noto-color-emoji',
  'if ! command -v google-chrome-stable >/dev/null; then d=$(mktemp -d); chmod 755 $d; curl -fsSL -o $d/chrome.deb ' + SITE + '/google-chrome-stable_current_$(dpkg --print-architecture).deb; apt-get install -y -q $d/chrome.deb; rm -rf $d; fi',
  RULE,
].join('; ');

const DNF = [
  'set -e',
  'dnf install -y tigervnc-server openbox liberation-fonts google-noto-emoji-fonts',
  `command -v google-chrome-stable >/dev/null || dnf install -y ${SITE}/google-chrome-stable_current_$(uname -m).rpm`,
  RULE,
].join('; ');

const asAdmin = (script: string): { readonly command: string; readonly admin: true } => ({ command: `sudo sh -c '${script}'`, admin: true });
const any = (programs: readonly string[]): string => `{ ${programs.map((p) => `command -v ${p}`).join(' || ')}; }`;

export const CHROME_TOOL = {
  label: 'Chrome for each person',
  bin: 'google-chrome-stable',
  /** All of it, not Chrome alone. */
  there: `${any(BROWSERS)} && command -v Xvnc && command -v vncpasswd && ${any(MANAGERS)} && test -f ${POLICY_FILE}`,
  how: { apt: asAdmin(APT), dnf: asAdmin(DNF) },
} as const;

/** The same in a terminal an admin sees, signed in over their own ssh: a password goes to sudo there, never to Beluga. */
export const installOver = (host: string): string => overSsh(host, `if command -v apt-get >/dev/null; then ${CHROME_TOOL.how.apt.command}; elif command -v dnf >/dev/null; then ${CHROME_TOOL.how.dnf.command}; else echo "Beluga knows no way to install Chrome on this system."; exit 3; fi`);
