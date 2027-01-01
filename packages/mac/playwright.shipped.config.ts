import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from '@playwright/test';
import base from './playwright.config.js';

// The app's specs on what a release ships (`npm run e2e:shipped` builds both first): the joined engine, and the built
// pages under the app's security policy. The usual run has neither, and 3.16.2 broke in both.
process.env.BELUGA_E2E_ENGINE ??= path.join(import.meta.dirname, '.shipped/daemon');

const specs = path.join(import.meta.dirname, 'e2e');
// Specs that load source files from the dev server; and a plugin's code comes from `beluga-plugin:` in the app, which a browser doesn't have.
const devOnly = readdirSync(specs).filter((f) => f === 'plugins.spec.ts' || (f.endsWith('.spec.ts') && readFileSync(path.join(specs, f), 'utf8').includes('/src/')));

// Spread, not defineConfig(base, …): that one would start the dev server too.
export default defineConfig({
  ...base,
  projects: [{ name: 'app', testIgnore: ['web/**', 'remote/**', ...devOnly] }],
  webServer: { command: `node e2e/shipped-server.mjs ${process.env.E2E_PORT}`, url: `http://localhost:${process.env.E2E_PORT}`, reuseExistingServer: false },
});
