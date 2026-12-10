/** A model that puts a few candidates in order for a request. */
export interface DecisionModel {
  /** Which one: results of another can't be mixed with its own. */
  readonly id: string;
  /** Every candidate, best first. Throws when it can't, or takes too long. */
  order(query: string, candidates: ReadonlyArray<{ readonly id: string; readonly text: string }>): Promise<readonly string[]>;
}
