import type { IconName } from '../components/Icon.js';
import type { PrivacyPane } from '../lib/privacy-model.js';

/** The macOS permissions' words (the welcome, and Settings › Agent › On this Mac): what each lets your agent do. All optional. */
export interface PermissionCopy {
  readonly pane: PrivacyPane;
  readonly icon: IconName;
  /** As System Settings names it. */
  readonly name: string;
  readonly why: string;
}

export const PERMISSIONS_GROUP = 'On this Mac';

export const MAC_PERMISSIONS: readonly PermissionCopy[] = [
  { pane: 'screen', icon: 'eye', name: 'Screen Recording', why: 'Your agent can take screenshots of your screen or one app’s window. macOS may reopen Beluga.' },
  { pane: 'accessibility', icon: 'pointer', name: 'Accessibility', why: 'Your agent can click and type in your other apps.' },
  { pane: 'disk', icon: 'folder', name: 'Full Disk Access', why: 'macOS stops asking each time your agent opens Documents, Desktop or iCloud Drive.' },
  { pane: 'automation', icon: 'wand', name: 'Automation', why: 'Your agent can ask apps like Finder, Safari or Music to do things. Each app has its own switch.' },
];
