import type { Method } from './api.js';

/**
 * Calls safe to send again when a link dropped before the answer came (BLG-1724): they only read, so
 * one that ran twice did nothing twice. Anything else may have run on the other computer, and says so
 * instead. A method not named here is never sent again.
 */
const READS: readonly Method[] = [
  'diff.load',
  'files.loadDir',
  'files.version',
  'files.localImage',
  'files.read',
  'files.readRange',
  'files.places',
  'files.searchContent',
  'files.searchNames',
  'files.listNames',
  'local.listDirs',
  'local.statFiles',
  'attachments.read',
  'workspaces.branches',
  'workspaces.worktreeInfo',
  'workspaces.binarySides',
  'workspaces.diffAhead',
  'workbench.excerpt',
  'workbench.setupLog',
  'workbench.prConversation',
  'workbench.search',
  'git.log',
  'git.mergePreview',
  'issues.get',
  'ci.log',
  'agent.steps',
  'agent.step',
  'claudeCode.steps',
  'claudeCode.step',
  'claudeCode.outputs',
  'claudeCode.output',
  'claudeCode.taskOutput',
  'env.get',
  'env.overview',
  'sentinel.runs',
  'sentinel.runGet',
  'sentinel.metricRead',
  'sentinel.envGet',
  'sentinel.podEnvGet',
  'factory.queue.list',
  'factory.setup.status',
  'factory.item.ending',
  'factory.chats.list',
  'factory.chats.read',
  'factory.chats.search',
  'factory.chats.wait',
  'machines.ask.wait',
  'machines.placement',
  'machines.ready.status',
  'machines.setup.status',
  'machines.download.piece',
  'machines.download.thumb',
  'machines.upload.check',
  'machines.ssh.here',
  // A move's pieces: read again, or written again as they were.
  'workspaces.moveCheck',
  'workspaces.moveChunk',
  'workspaces.moveReceive',
  'plans.moveCheck',
  'plans.moveChunk',
  'plans.moveReceive',
  'sentinel.moveCheck',
  'sentinel.moveChunk',
  'sentinel.moveReceive',
];
const SAFE: ReadonlySet<string> = new Set(READS);

export const safeToRepeat = (method: string): boolean => SAFE.has(method);

/** Why a call that isn't sent again failed: it reached the link, and nobody knows if it ran. */
export const mayHaveRun = (name: string): string => `The link to ${name} dropped before it answered. It may have run there: check before you try again.`;

/** The link went, or nobody answered on it: said by this side, so nobody knows if the call ran. Not an answer of the other computer. */
export const linkGone = (err: unknown): boolean =>
  /dropped before it answered|can[’']t be reached right now|didn[’']t answer in time|closed the link|^The link to the factory closed|isn[’']t connected right now|is offline\b.*Try again once/.test(err instanceof Error ? err.message : String(err));
