import { z } from 'zod';
import { REPORT_DAYS } from '../shared/capabilities.js';

/** What your MCP servers, tools and skills cost and how often they ran (the Usage tab; src/capabilities). Browser-safe: zod only. */
export const CAPABILITIES_API = {
  // Uses over the last `days`, context estimates and what to turn off → CapabilityReport. `fresh`: ask your agents again what they have.
  'capabilities.report': { args: z.tuple([z.object({ days: z.union([z.literal(REPORT_DAYS[0]), z.literal(REPORT_DAYS[1]), z.literal(REPORT_DAYS[2])]), fresh: z.boolean().optional() }).strict()]) },
} as const;
