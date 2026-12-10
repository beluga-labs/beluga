/** The model works and won't take this request, such as one that is too long for it: the next one may be fine. */
export class DecisionRefused extends Error {}

/** A model that puts a few candidates in order for a request. */
export interface DecisionModel {
  /** Which one: results of another can't be mixed with its own. */
  readonly id: string;
  /** Every candidate, best first. Throws DecisionRefused when it can't answer this one, and another error when it can't answer at all or takes too long. */
  order(query: string, candidates: ReadonlyArray<{ readonly id: string; readonly text: string }>): Promise<readonly string[]>;
}
