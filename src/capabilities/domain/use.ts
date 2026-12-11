import { createHash } from 'node:crypto';
import type { StepRecord } from '../../shared/steps.js';
import { type Capability, type CapabilityKind, capabilityOf, skillCapability } from './capability.js';

/**
 * One use of a capability, as it's kept: what ran, where, how long and how much came back. Never
 * the prompt, what went in or what came out. Pure.
 */
export interface CapabilityUse {
  /** The tool call's id: the live record and the transcript of the same call share it. */
  readonly call: string;
  readonly capability: string;
  readonly kind: CapabilityKind;
  readonly server?: string;
  readonly name: string;
  /** The agent that used it ('claude', 'codex', an ACP agent's id). */
  readonly runtime: string;
  /** The project's folder, or the folder the agent worked in when it's no project's. */
  readonly project?: string;
  /** When it started (epoch ms). */
  readonly at: number;
  readonly ms?: number;
  /** Characters that came back. */
  readonly size?: number;
  readonly error?: true;
  /** It ended. A use that never did (the agent died) stays without. */
  readonly ended?: true;
}

/** Where a call happened. */
export interface UsePlace {
  readonly runtime: string;
  /** The run it belongs to: part of the key for an agent whose call ids aren't unique. */
  readonly run: string;
  readonly project?: string;
}

/** How a call ended. */
export interface UseEnd {
  readonly ms?: number;
  readonly size?: number;
  readonly failed?: boolean;
}

/** Runtimes whose call ids are unique everywhere and written in their transcripts: these ids are kept as they are. */
const UNIQUE_IDS = new Set(['claude', 'codex']);

export function callKey(id: string, place: Pick<UsePlace, 'runtime' | 'run'>): string {
  if (UNIQUE_IDS.has(place.runtime) && /^[\w:.-]{1,200}$/.test(id)) return id;
  return `h:${createHash('sha256').update(`${place.runtime}\n${place.run}\n${id}`).digest('hex').slice(0, 32)}`;
}

/** The key of a skill that went in with a message (Codex: no tool call of its own): its turn's. */
export const skillKey = (turn: string, name: string): string => `skill:${turn}:${name}`;

/** The key of something known only by when it happened. A conversation continued in another file copies its lines with their times, so it stays one. */
export const timedKey = (at: number, what: string): string => `t:${createHash('sha256').update(`${at}\n${what}`).digest('hex').slice(0, 32)}`;

/** A use, field by field: nothing else of a step can get in. */
export function useOf(capability: Capability, call: string, at: number, place: UsePlace, end?: UseEnd): CapabilityUse {
  return {
    call,
    capability: capability.id,
    kind: capability.kind,
    ...(capability.server ? { server: capability.server } : {}),
    name: capability.name,
    runtime: place.runtime,
    ...(place.project ? { project: place.project } : {}),
    at,
    ...(end ? { ...endOf(end), ended: true as const } : {}),
  };
}

export const endOf = (end: UseEnd): Pick<CapabilityUse, 'ms' | 'size' | 'error'> => ({
  ...(end.ms !== undefined ? { ms: Math.max(0, Math.round(end.ms)) } : {}),
  ...(end.size !== undefined ? { size: end.size } : {}),
  ...(end.failed ? { error: true as const } : {}),
});

/** The use a step records: once it ended (a running step says nothing yet); undefined for a step that uses no capability. */
export function useOfStep(step: StepRecord, place: UsePlace, servers: readonly string[]): CapabilityUse | undefined {
  const capability = step.kind === 'tool' && step.tool ? capabilityOf(step.tool, step.input, servers) : undefined;
  if (!capability) return undefined;
  const failed = step.status === 'error' || step.isError === true;
  return useOf(capability, callKey(step.id, place), step.startedAt, place, step.status === 'running' ? undefined : { ms: step.durationMs, size: step.outputChars ?? step.output?.length ?? 0, failed });
}

/** A skill given with a message, whole at once: no time or size of its own. */
export function useOfSkill(name: string, turn: string, at: number, place: UsePlace): CapabilityUse | undefined {
  const capability = skillCapability(name);
  return capability ? useOf(capability, skillKey(turn, capability.name), at, place, {}) : undefined;
}
