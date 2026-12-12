import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { NO_CHOICE, NOTHING_SEEN, SEEN, type SwitchChoice, type SwitchKept } from '../ports/switch-log.js';

/**
 * ~/.beluga/capability-switch.json: whether your agents work through the search, and counts of how it
 * goes. No agent may write it (core/shares.ts, agent/policy.ts): only you turn the switch.
 */
export const SWITCH_FILE = 'capability-switch.json';

const count = z.number().int().min(0).catch(0).default(0);
const Choice = z.object({
  on: z.boolean(),
  since: z.number().optional(),
  without: z.array(z.string()).catch([]).default([]),
  proposed: z.object({ at: z.number(), top5: z.number() }).optional().catch(undefined),
  no: z.literal(true).optional().catch(undefined),
  seen: z.object(Object.fromEntries(SEEN.map((s) => [s, count])) as Record<(typeof SEEN)[number], typeof count>).catch(NOTHING_SEEN).default(NOTHING_SEEN),
});

export class SwitchFile implements SwitchKept {
  private choice: SwitchChoice;

  /** `null`: in memory only. */
  constructor(private readonly file: string | null) {
    this.choice = read(file);
  }

  get(): SwitchChoice {
    return this.choice;
  }

  put(choice: SwitchChoice): void {
    this.choice = choice;
    if (!this.file) return;
    mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(choice, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

/** A file that can't be read is off: your agents have their own tools. */
function read(file: string | null): SwitchChoice {
  if (!file) return NO_CHOICE;
  try {
    const parsed = Choice.safeParse(JSON.parse(readFileSync(file, 'utf8')));
    return parsed.success ? (parsed.data as SwitchChoice) : NO_CHOICE;
  } catch {
    return NO_CHOICE;
  }
}
