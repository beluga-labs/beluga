import path from 'node:path';
import base from '../../../packages/mac/playwright.config.js';

/** The app's own e2e setup (packages/mac), with only the specs that verify.mjs names, and no retry. */
const mac = path.resolve(import.meta.dirname, '../../../packages/mac');
const specs = JSON.parse(process.env.VERIFY_SPECS ?? '[]') as string[];

export default {
  ...base,
  retries: 0,
  reporter: [['list', { printSteps: true }]],
  outputDir: path.join(process.env.SHOTS!, 'failures'),
  globalTeardown: path.join(mac, 'e2e/global-teardown.ts'),
  webServer: { ...base.webServer, cwd: mac },
  use: { ...base.use, screenshot: 'only-on-failure' },
  // One project per spec: they are in different folders.
  projects: specs.map((spec) => ({ name: path.basename(spec, '.spec.ts'), testDir: path.dirname(spec), testMatch: path.basename(spec) })),
};
