import { useState } from 'react';
import { Button, Dot } from '../components/ui.js';
import { webServed } from '../lib/boot.js';
import { type PrivacyPane, requestPrivacy, usePrivacyAccess } from '../lib/privacy.js';
import { keyPlatform } from '../lib/shortcuts-model.js';
import { MAC_PERMISSIONS, PERMISSIONS_GROUP } from './mac-permissions-copy.js';
import { Group, Row } from './settings-controls.js';

/**
 * Settings › Agent › On this Mac: the macOS permissions your agent may need, each optional, with
 * whether Beluga has it and a button to its System Settings pane. Only in the app on a Mac.
 */
/** Only the app on a Mac has them to ask for. */
export const hasPermissions = (): boolean => keyPlatform() === 'mac' && !webServed();

export function MacPermissions() {
  return hasPermissions() ? <Permissions /> : null;
}

function Permissions() {
  const { access, recheck } = usePrivacyAccess();
  const [failed, setFailed] = useState<{ readonly pane: PrivacyPane; readonly why: string }>();
  const open = (pane: PrivacyPane): void => {
    setFailed(undefined);
    requestPrivacy(pane).then(recheck, (err: unknown) => setFailed({ pane, why: err instanceof Error ? err.message : String(err) }));
  };
  return (
    <Group title={PERMISSIONS_GROUP}>
      {MAC_PERMISSIONS.map((p) => {
        const granted = access?.[p.pane] === 'granted';
        return (
          <Row key={p.pane} label={p.name} detail={failed?.pane === p.pane ? failed.why : p.why}>
            {granted ? (
              <>
                <Dot tone="ok" /> Allowed
              </>
            ) : null}
            <Button size="small" variant={granted ? 'quiet' : 'plain'} onClick={() => open(p.pane)}>
              {granted ? 'Change…' : 'Allow…'}
            </Button>
          </Row>
        );
      })}
    </Group>
  );
}
