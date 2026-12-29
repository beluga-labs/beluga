import { z } from 'zod';

/**
 * What keeps a member's work from going on at a factory, in plain words, with the one thing that puts it
 * right and who can do that (factory/doctor). Browser-safe: zod only.
 */

export const CareFix = z.discriminatedUnion('do', [
  /** Open their Chrome there, to sign in. */
  z.object({ do: z.literal('chrome') }),
  /** A tool of theirs: sign in, type its key, turn it on, or look at it. */
  z.object({ do: z.literal('tool'), tool: z.string().max(40), label: z.string().max(80), how: z.enum(['sign-in', 'values', 'on', 'look']) }),
  /** Their own agent there. */
  z.object({ do: z.literal('agent'), agent: z.string().max(40) }),
  /** The factory's page, for its admins. */
  z.object({ do: z.literal('page') }),
]);
export type CareFix = z.infer<typeof CareFix>;

export const Finding = z.object({
  /** The same thing has the same id, however often it is found. */
  id: z.string().max(120),
  part: z.enum(['chrome', 'tool', 'agent', 'program', 'disk', 'memory']).catch('tool'),
  /** Of what: a tool's name, "claude"… */
  of: z.string().max(80),
  /** One sentence, with no full stop. */
  why: z.string().max(400),
  /** beluga: it puts it right by itself. you: only its owner can. admin: only an admin can. */
  who: z.enum(['beluga', 'you', 'admin']),
  fix: CareFix.optional().catch(undefined),
});
export type Finding = z.infer<typeof Finding>;

/** One thing a person does, and the whales that wait for it. */
export const Care = z.object({ finding: Finding, whales: z.array(z.string().max(200)).max(50), at: z.number() });
export type Care = z.infer<typeof Care>;
