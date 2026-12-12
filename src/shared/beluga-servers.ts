/** Beluga's own MCP servers, as its tools name them: `beluga`, `beluga_board`… Browser-safe. Pure. */

/** Names are written with other characters as `_` in a tool's name, so `beluga board` counts too: no one else may pass for one of these. */
export const isBelugaServer = (name: string): boolean => /^beluga(_[a-z]+)*$/i.test(name.replace(/[^a-zA-Z0-9_-]/g, '_'));

/** A tool of one of them, by its full name (`mcp__beluga_board__task_get`). `beluga_db2` is someone else's. */
export const isBelugaToolName = (tool: string): boolean => isBelugaServer(/^mcp__(.+?)__./.exec(tool)?.[1] ?? '');
