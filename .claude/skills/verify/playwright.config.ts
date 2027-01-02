import path from 'node:path';
import base from '../../../packages/mac/playwright.config.js';

/** The app's own e2e setup (packages/mac), with only the specs that verify.mjs names, and no retry. */
const mac = path.resolve(import.meta.dirname, '../../../packages/mac');
const specs = JSON.parse(process.env.VERIFY_SPECS ?? '[]') as string[];

export default {
  ...base,
  retries: 0,
  // The smoke test is one long flow, and each wait in it has its own limit.
  timeout: 120_000,
  reporter: [
    ['list', { printSteps: true }],
    ['json', { outputFile: process.env.VERIFY_RESULTS }],
  ],
  outputDir: path.join(process.env.SHOTS!, 'failures'),
  globalTeardown: path.join(mac, 'e2e/global-teardown.ts'),
  webServer: { ...base.webServer, cwd: mac },
  use: { ...base.use, screenshot: 'only-on-failure', actionTimeout: 15_000 },
  // One project per spec, for its exact path: they are in different folders, and a subfolder can have a copy.
  projects: specs.map((spec) => ({ name: spec, testDir: path.dirname(spec), testMatch: new RegExp(`^${spec.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) })),
};
