import type { CallPersonView } from '@beluga/shared/calls.js';

/** "bob", "bob and mia", "bob, mia and 2 more". */
export function namesOf(people: readonly Pick<CallPersonView, 'name'>[]): string {
  const names = people.map((p) => p.name);
  if (names.length <= 1) return names[0] ?? 'Nobody';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  if (names.length === 3) return `${names[0]}, ${names[1]} and ${names[2]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}
