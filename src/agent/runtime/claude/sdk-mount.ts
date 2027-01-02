import { type McpSdkServerConfigWithInstance, type SdkMcpToolDefinition, createSdkMcpServer } from '@anthropic-ai/claude-agent-sdk';
import { takesOldNames } from '../../old-names.js';
import { type ToolSuite, inThisRun } from '../../tool-kit.js';

/** Claude's fast path: a suite of Beluga's tools as an in-process SDK server (no transport, no token). */
export function sdkServer(suite: ToolSuite): McpSdkServerConfigWithInstance {
  const config = createSdkMcpServer({ name: suite.name, version: suite.version, ...(suite.alwaysLoad ? { alwaysLoad: true } : {}), tools: inThisRun(suite).tools as SdkMcpToolDefinition[] });
  takesOldNames(config.instance);
  return config;
}

/** Every suite of a run, by its server name, mounted in-process. */
export function sdkServers(suites: Readonly<Record<string, ToolSuite | undefined>>): Record<string, McpSdkServerConfigWithInstance> {
  return Object.fromEntries(Object.entries(suites).flatMap(([name, suite]) => (suite ? [[name, sdkServer(suite)]] : [])));
}
