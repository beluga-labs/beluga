import { describe, expect, it } from 'vitest';
import { devDriveBrief, devDriveLine } from '../src/core/assistant/dev-drive-brief.js';

/** BLG-1069: what Your PC is asked when you press Set It Up for Me: everything that keeps it safe. */

const GB = 1024 ** 3;
const brief = devDriveBrief({ name: 'game', root: 'C:\\code\\game', trackedBytes: 14 * GB, ignoredBytes: 6 * GB, freeBytes: 300 * GB, drive: 'C:\\', worktrees: 3 });

describe('the Dev Drive brief', () => {
  it('says the project, its size and the space there is, and what changes', () => {
    expect(brief).toContain('The project: C:\\code\\game (about 20 GB (14 GB tracked by git, 6.0 GB more it ignores)). Beluga has 3 worktrees of it');
    expect(brief).toContain('Free on C:\\: 300 GB.');
    expect(devDriveLine('game')).toBe('Set up a Dev Drive and move game onto it');
  });

  it('keeps every disk but the new one untouched, and the project safe until the copy is checked', () => {
    expect(brief).toContain('Never format, partition or change any disk or volume other than the new virtual disk');
    expect(brief).toContain('Never use `clean` in diskpart');
    expect(brief).toContain('The original is only ever renamed (on its own drive) and later sent to the Recycle Bin, never deleted outright');
    expect(brief).toContain('If any step fails, put everything back the way it was');
    expect(brief).toContain('wait for my go-ahead before steps 2, 3 and 5');
  });

  it('does it the way that works on every Windows 11 edition', () => {
    expect(brief).toContain('Do not use New-VHD: it needs Hyper-V, which Windows 11 Home doesn\'t have');
    expect(brief).toContain('type=expandable');
    expect(brief).toContain('Format-Volume -DriveLetter <letter> -DevDrive');
    expect(brief).toContain('Mount-DiskImage');
    expect(brief).toContain('robocopy "C:\\code\\game" "<letter>:\\Projects\\game" /E /COPY:DAT /DCOPY:DAT');
    expect(brief).toContain('New-Item -ItemType Junction -Path "C:\\code\\game"');
    expect(brief).toContain('Windows 10 has no Dev Drives, so stop there');
  });

  it('says so when what git ignores isn’t measured yet', () => {
    const early = devDriveBrief({ name: 'game', root: 'C:\\g', trackedBytes: GB, freeBytes: 100 * GB, drive: 'C:\\', worktrees: 1 });
    expect(early).toContain('at least 1.0 GB (what git tracks; what it ignores isn\'t measured yet: measure the folder first)');
    expect(early).toContain('Beluga has 1 worktree of it');
  });
});
