import type { PrivacyPane } from '../lib/privacy-model.js';

/** The macOS permissions' words (Settings › Agent › On this Mac): what each lets your agent do. All optional. */
export interface PermissionCopy {
  readonly pane: PrivacyPane;
  /** As System Settings names it. */
  readonly name: string;
  readonly why: string;
}

export const PERMISSIONS_GROUP = 'On this Mac';

export const MAC_PERMISSIONS: readonly PermissionCopy[] = [
  { pane: 'screen', name: 'Screen Recording', why: 'Your agent can take screenshots of your screen or one app’s window. macOS may reopen Beluga.' },
  { pane: 'accessibility', name: 'Accessibility', why: 'Your agent can click and type in your other apps.' },
  { pane: 'disk', name: 'Full Disk Access', why: 'macOS stops asking each time your agent opens Documents, Desktop or iCloud Drive.' },
  { pane: 'automation', name: 'Automation', why: 'Your agent can ask apps like Finder, Safari or Music to do things. Each app has its own switch.' },
];
