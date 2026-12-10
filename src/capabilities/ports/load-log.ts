/**
 * What your agents' conversations were given: each MCP server's tools and instructions, each
 * skill's description, as names and sizes. It says what a server costs, and since when it's there.
 */
export interface Loaded {
  readonly at: number;
  readonly servers: ReadonlyArray<{ readonly name: string; readonly tools?: readonly string[]; readonly instructions?: number }>;
  readonly skills: ReadonlyArray<{ readonly name: string; readonly chars: number }>;
}

export interface LoadedServer {
  readonly name: string;
  readonly first: number;
  readonly last: number;
  readonly tools: readonly string[];
  readonly instructions?: number;
}

export interface LoadedSkill {
  readonly name: string;
  readonly first: number;
  readonly last: number;
  readonly chars: number;
}

export interface LoadLog {
  add(runtime: string, loaded: Loaded): void;
  /** By folded name (domain/capability.ts fold). */
  servers(runtime: string): ReadonlyMap<string, LoadedServer>;
  skills(runtime: string): ReadonlyMap<string, LoadedSkill>;
  /** False: it couldn't be written. */
  flush(): boolean;
}
