import { capabilityReportOf } from '../capabilities/launch.js';
import type { Session } from '../core/session.js';
import type { Args, Method } from './api.js';

/** What each `capabilities.*` method does (see capabilities-api.ts). */

type CapabilitiesMethod = Extract<Method, `capabilities.${string}`>;
type CapabilitiesHandlers = { readonly [M in CapabilitiesMethod]: (s: Session, ...args: Args<M>) => unknown };

export const CAPABILITIES_HANDLERS = {
  'capabilities.report': (s, { days, fresh }) => capabilityReportOf(s, days, fresh),
} satisfies CapabilitiesHandlers;
