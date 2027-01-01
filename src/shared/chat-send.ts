/**
 * How a message from one agent goes into another chat. In a file of its own: the phone's typecheck reads
 * core/threads/model.ts, and an import from agent/types.ts there brings in the whole agent runtime.
 */

/**
 * How a message from one agent reaches a chat at work. `steer` (the default): into the running turn, read at the
 * next step. `queue`: after the turn. `interrupt`: the turn stops and the message is next. An idle chat just starts.
 */
export type ChatSendMode = 'steer' | 'queue' | 'interrupt';

/** How a message reached its chat: what happened, which can be gentler than the mode that was asked. */
export type ChatDelivery = 'started' | 'queued' | 'steered' | 'interrupted';
