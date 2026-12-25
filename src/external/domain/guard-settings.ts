/**
 * Settings that change what guards you, in words for a card's title: its detail is long and can be
 * cut, so a change of one of these is named first, before you say yes (adapters/tools/method-tool.ts).
 */
const GUARDS: Readonly<Record<string, string>> = {
  mainFolderChats: 'Chats in a main folder',
  selfApproval: 'Ask before my agent runs commands',
  outsideEdits: 'Edits outside shared folders',
  moveToWorktree: 'When a chat needs to change files',
  othersRunHere: 'Let My Other Devices Run Work Here',
  sameEnvOnDevices: 'Keep the Same .env Files and Variables',
  friendWorktrees: 'Friends may start work here',
  chatClaude: 'Who may ask your agent in chats',
  tunnel: 'How friends reach you',
  autopilotWait: 'Autopilot’s wait for your answer',
  standInNote: 'Full Autopilot’s instructions',
  claudeArgs: 'Claude Code’s extra arguments',
  codexArgs: 'Codex’s extra arguments',
  shell: 'Shell',
  shellArgs: 'The shell’s extra arguments',
};

/** The guards that a settings change touches, each with its new value; '' when it touches none. */
export function guardWords(patch: unknown): string {
  if (!patch || typeof patch !== 'object') return '';
  const named = Object.entries(patch).flatMap(([key, value]) => (Object.hasOwn(GUARDS, key) ? [`${GUARDS[key]} (${key}: ${short(value)})`] : []));
  return named.join(', ');
}

function short(value: unknown): string {
  const text = (typeof value === 'string' ? value : (JSON.stringify(value) ?? '')).replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ');
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
}
