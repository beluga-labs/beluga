import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

/**
 * What the connectors keep on this computer: ~/.beluga/outside.json, readable only by you (0600),
 * with the tokens. Screens and the state never get it (model.ts is what they see), and it does not go
 * to your other computers.
 */

const Person = z.object({ id: z.string().min(1), name: z.string() });
export type Person = z.infer<typeof Person>;

const RepoSchema = z.object({
  projectId: z.string().min(1),
  host: z.string().min(1),
  owner: z.string().min(1),
  repo: z.string().min(1),
  public: z.literal(true).optional(),
  /** The newest comment seen there, by GitHub's clock (ms): none before the first look. */
  issues: z.number().optional(),
  pulls: z.number().optional(),
});
export type SavedRepo = z.infer<typeof RepoSchema>;

const BotSchema = z.object({
  token: z.string().min(1),
  bot: Person,
  me: Person.optional(),
  /** Servers and groups you wrote to the bot in: only there may others ask. */
  places: z.array(z.string()).default([]),
  /** Telegram: the next update to ask for. */
  offset: z.number().int().optional(),
});
export type SavedBot = z.infer<typeof BotSchema>;

const SavedSchema = z.object({
  github: z.object({ me: Person, repos: z.array(RepoSchema).default([]) }).optional().catch(undefined),
  linear: z.object({ key: z.string().min(1), me: Person, workspace: z.string().optional(), since: z.number().optional() }).optional().catch(undefined),
  discord: BotSchema.optional().catch(undefined),
  telegram: BotSchema.optional().catch(undefined),
  /** `<app>:<message>` taken lately, oldest first. */
  taken: z.array(z.string()).default([]).catch([]),
  /** `<app>:<conversation>` → the whale talked to last there. */
  last: z.record(z.string(), z.string()).default({}).catch({}),
});
export type OutsideSaved = z.infer<typeof SavedSchema>;

export const outsideFile = (home: string): string => path.join(home, 'outside.json');
export const nothingSaved = (): OutsideSaved => SavedSchema.parse({});

/** No file yet: nothing is connected. One that can't be read is an error to say, never to write over. */
export function loadOutside(file: string | null): OutsideSaved {
  if (!file) return nothingSaved();
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return nothingSaved();
    throw err;
  }
  try {
    return SavedSchema.parse(JSON.parse(text));
  } catch {
    // Its words could quote a token: say nothing of them.
    renameSync(file, `${file}.broken`);
    return nothingSaved();
  }
}

export function saveOutside(file: string | null, saved: OutsideSaved): void {
  if (!file) return;
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(saved, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
}
