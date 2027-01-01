import type { KeepDays } from '../lib/dictation-history-model.js';

/** How long past dictations stay, as Settings' choices say it. */
export const KEEP_LABELS: Readonly<Record<KeepDays, string>> = { 1: '1 day', 7: '7 days', 30: '30 days', 90: '90 days', 0: 'Until I delete them' };

export const keptFor = (keep: KeepDays, where: string): string => (keep === 0 ? `Kept on ${where} until you delete them` : `Kept on ${where} for ${KEEP_LABELS[keep]}`);
