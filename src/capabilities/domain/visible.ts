/** What a conversation's own role asks of the agent: to move a main folder's change to a worktree, to end its dialogue, to say how a sentinel's run went. */
const ROLE = ['beluga:beluga/continue_in_worktree', 'beluga:beluga/end_dialogue', 'beluga:beluga_sentinel/sentinel_stop', 'beluga:beluga_dashboard/sentinel_measure'];
/**
 * The Beluga tools an agent always has in its context, also once it searches for the others. Agents
 * use these without being asked, so they never look for them: a call of one says nothing about a
 * search, and a search never offers one.
 */
const TOOLS = new Set(['beluga:beluga/send_chat', 'beluga:beluga_view/show', ...['task_list', 'task_get', 'task_update', 'task_brief_edit', 'task_note', 'task_attach_proof'].map((t) => `beluga:beluga_board/${t}`), ...ROLE]);
/** The whole suite of a conversation's own role: a plan's chat, a friend's task, Your Mac. */
const SUITES = /^beluga:beluga_(plan|task|mac)\//;

export const alwaysVisible = (capability: string): boolean => TOOLS.has(capability) || SUITES.test(capability);
