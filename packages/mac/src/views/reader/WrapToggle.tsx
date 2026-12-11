import { IconButton } from '../../components/ui.js';
import { setPrefs } from '../../lib/prefs.js';

/** Wrap long lines, or let them scroll sideways, in a file previewed in the panel (Files, Scratch). Kept for next time. */
export function WrapToggle({ wrap }: { wrap: boolean }) {
  return <IconButton size="small" icon="wrap" label={wrap ? 'Don’t wrap long lines' : 'Wrap long lines'} active={wrap} onClick={() => setPrefs({ panelWrap: !wrap })} />;
}
