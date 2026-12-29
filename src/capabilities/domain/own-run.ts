/** Who asked for a run, as the agent host knows it. */
export interface RunFor {
  /** Who asked: you (`self`) or another person. Trust doesn't change this: a friend with Full trust is still a friend. */
  readonly requester: string;
  readonly self: string;
  /** The external agent that asked through you, if one did. */
  readonly external?: string;
  /** A guest invited into one project. */
  readonly guest?: boolean;
}

/** A run you asked for yourself: the only kind that gets at your servers, skills and their use. Pure. */
export const isOwnRun = (run: RunFor): boolean => run.requester === run.self && !run.external && !run.guest;
