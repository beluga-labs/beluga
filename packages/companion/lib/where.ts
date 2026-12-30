/** The screen a topic opens (`on`: one of your computers', for its conversations); none: nothing to open. */
export function topicHref(topic: string | undefined, on?: string): string | undefined {
  if (!topic) return undefined;
  if (topic === 'tasks') return '/tasks';
  if (topic === 'inbox') return '/inbox';
  const m = /^(conv|chat|task|plan|sentinel|dashboard):(.+)$/.exec(topic);
  if (!m) return undefined;
  return `/${m[1]}/${encodeURIComponent(m[2]!)}${on && m[1] === 'conv' ? `?on=${encodeURIComponent(on)}` : ''}`;
}
