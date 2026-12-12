import { pickDecisionModel } from '../capabilities/decision.js';
import { capabilityReportOf, comparisonViewOf, ownConnectionsOf, switchingOf } from '../capabilities/launch.js';
import type { Session } from '../core/session.js';
import type { Args, Method } from './api.js';

/** What each `capabilities.*` method does (see capabilities-api.ts). */

type CapabilitiesMethod = Extract<Method, `capabilities.${string}`>;
type CapabilitiesHandlers = { readonly [M in CapabilitiesMethod]: (s: Session, ...args: Args<M>) => unknown };

export const CAPABILITIES_HANDLERS = {
  'capabilities.report': (s, { days, fresh }) => capabilityReportOf(s, days, fresh),
  'capabilities.connections': (s, { fresh }) => ownConnectionsOf(s).view(fresh),
  'capabilities.signIn': (s, { id, account }) => ownConnectionsOf(s).signIn(id, account),
  'capabilities.cancelSignIn': (s, { id }) => ownConnectionsOf(s).cancelSignIn(id),
  'capabilities.renameAccount': (s, { account, name }) => ownConnectionsOf(s).rename(account, name),
  'capabilities.removeAccount': (s, { account }) => ownConnectionsOf(s).remove(account),
  'capabilities.removeSignIns': (s) => ownConnectionsOf(s).removeAll(),
  'capabilities.comparison': (s) => comparisonViewOf(s),
  'capabilities.pickDecisionModel': (s, { model }) => pickDecisionModel(s, model),
  'capabilities.searchSwitch': (s) => switchingOf(s).view(),
  'capabilities.setSearch': (s, { on, early }) => switchingOf(s).turn(on, early),
  'capabilities.setProjectSearch': (s, { root, on }) => switchingOf(s).project(root, on),
  'capabilities.answerSearch': (s, { id, yes }) => switchingOf(s).answer(id, yes),
} satisfies CapabilitiesHandlers;
