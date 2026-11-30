import { useEffect } from 'react';
import { worthAsking } from '@beluga/shared/copy-choice.js';
import { openSheet } from '../lib/sheets.js';
import { useCopyChoice } from './CopyField.js';

/** Projects already asked (on this computer): never asked twice. */
const KEY = 'beluga.devDriveAsked';

const asked = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[];
  } catch {
    return [];
  }
};

/**
 * Ask once (BLG-1069): the first time a heavy project's home opens on Windows (a full copy of a
 * minute or more, or tight on space), where a Dev Drive would make its worktrees instant and
 * nobody has picked how its worktrees are made yet, What's a
 * Dev Drive? opens by itself with the three ways (a Dev Drive, Work in the Main Folder, Keep
 * Separate Copies). Never again for that project, whatever was picked.
 */
export function useAskDevDriveOnce(projectId: string | undefined): void {
  const choice = useCopyChoice(projectId);
  const due = Boolean(projectId && choice?.devDriveHelps && choice.mode === 'auto' && choice.source === 'default' && worthAsking(choice));
  useEffect(() => {
    if (!due || !projectId || asked().includes(projectId)) return;
    try {
      localStorage.setItem(KEY, JSON.stringify([...asked(), projectId].slice(-200)));
    } catch {
      // Not kept: asked again next time, nothing worse.
    }
    openSheet({ kind: 'dev_drive', projectId });
  }, [due, projectId]);
}
