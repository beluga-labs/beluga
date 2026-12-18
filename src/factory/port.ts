import type { DeviceCert, DeviceRoster, Forget } from '../companion/protocol.js';
import type { Admitted } from './members.js';

/** What a factory's Machines asks of its member book (BLG-1522): the firewall's question, and members' rosters. */
export interface FactoryPort {
  /** An app of a live member, by its link key (hex). */
  admit(linkHex: string): Admitted | undefined;
  /** A member's app told its roster and forgets: returns the devices newly cut off. */
  takeRoster(peerId: string, roster: DeviceRoster | undefined, forgotten: readonly Forget[]): DeviceCert[];
}
