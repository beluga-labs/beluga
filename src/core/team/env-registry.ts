import type { TeamEnv } from './env-share.js';

/** This session's teammates' env (env-share.ts), while the network is on: what else asks what a team shares. */
const services = new WeakMap<object, TeamEnv>();
export const teamEnvOf = (session: object): TeamEnv | undefined => services.get(session);
export const attachTeamEnv = (session: object, env: TeamEnv): void => void services.set(session, env);
