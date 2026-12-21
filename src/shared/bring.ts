import { z } from 'zod';

/**
 * A project a message to a factory @mentions, as the sender's computer has it: the name it was
 * mentioned by, its git address (none: no remote the factory could clone), and how much of its main
 * folder's work isn't on that remote. Never a path, a file's name or its contents. Browser-safe.
 */
export const BringProject = z.object({
  name: z.string().trim().min(1).max(100),
  /** https or ssh, with no password in it. */
  origin: z
    .string()
    .max(500)
    .regex(/^(?:https:\/\/|ssh:\/\/|[\w.-]+@[\w.-]+:)[^\s]+$/)
    .optional(),
  /** Files changed and not committed. */
  changed: z.number().int().min(0).max(1_000_000).optional(),
  /** Commits on its branch that no remote has. */
  unpushed: z.number().int().min(0).max(1_000_000).optional(),
});
export type BringProject = z.infer<typeof BringProject>;

/** The most projects one message brings. */
export const MAX_BRING = 5;
export const Bring = z.array(BringProject).max(MAX_BRING);

/** Words that name an agent, whatever a project is called. */
const AGENT_WORDS = new Set(['claude', 'claudes', 'agents']);

const withoutCode = (text: string): string => text.replace(/```[\s\S]*?(?:```|$)/g, ' ').replace(/`[^`\n]*`/g, ' ');

/**
 * Which of `names` the words tag ("@transkribe", any case), in the order given. A longer name
 * ("@app.js"), a path ("@app/src") or a tag in code is not the project; `taken`: names that mean
 * someone else first (a friend's tag).
 */
export function projectsTagged(text: string, names: readonly string[], taken: readonly string[] = []): string[] {
  if (!text.includes('@')) return [];
  const words = withoutCode(text);
  const others = new Set(taken.map((t) => t.toLowerCase()));
  return names.filter((name) => {
    const low = name.toLowerCase();
    if (!name || AGENT_WORDS.has(low) || others.has(low)) return false;
    return new RegExp(`(?:^|[\\s({"'“])@${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}_/+-]|[.:][\\p{L}\\p{N}_])`, 'iu').test(words);
  });
}
