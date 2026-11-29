import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { devDriveScript, devDriveSetupOn, readDriveResult } from '../src/workspaces/dev-drive.js';
import { type MoveSteps, differs, moveWithLink } from '../src/workspaces/project-move.js';

/**
 * BLG-1069: Beluga makes a Dev Drive and moves a project onto it. Windows does the work (diskpart,
 * Format-Volume, robocopy, a junction); what's checked here is everything around it: the script,
 * the switch it's behind, and that the move never loses or half-moves the project.
 */

const dirs: string[] = [];
const tmp = (): string => {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'devdrive-')));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const write = (file: string, text: string): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};

/** The same steps on a Mac: cp keeps times, a symlink stands in for the junction. */
const mac: MoveSteps = {
  copy: async (from, to) => void execFileSync('cp', ['-R', '-P', '-p', from, to]),
  link: (to, at) => symlinkSync(to, at),
};

function project(): { parent: string; dir: string } {
  const parent = tmp();
  const dir = path.join(parent, 'game');
  write(path.join(dir, 'Assets', 'Player.cs'), 'class Player {}\n');
  write(path.join(dir, 'Library', 'cache.bin'), 'cache\n');
  symlinkSync('Assets/Player.cs', path.join(dir, 'player-link'));
  return { parent, dir };
}

describe('the switch', () => {
  it('is off unless it’s Windows and BELUGA_DEV_DRIVE_SETUP=1', () => {
    expect(devDriveSetupOn({}, 'win32')).toBe(false);
    expect(devDriveSetupOn({ BELUGA_DEV_DRIVE_SETUP: '1' }, 'darwin')).toBe(false);
    expect(devDriveSetupOn({ BELUGA_DEV_DRIVE_SETUP: '1' }, 'win32')).toBe(true);
  });
});

describe('the Dev Drive script', () => {
  const script = devDriveScript({ vhdx: "C:\\Beluga\\Dev Drive's.vhdx", maxGB: 30, label: 'Beluga Dev Drive', result: 'C:\\Temp\\r.json' });

  it('makes an expandable virtual disk of at least 50 GB, formats it as a Dev Drive and mounts it at startup', () => {
    expect(script).toContain('create vdisk file="C:\\Beluga\\Dev Drive\'\'s.vhdx" maximum=51200 type=expandable');
    expect(script).toContain('Format-Volume -DriveLetter $part.DriveLetter -DevDrive');
    expect(script).toContain('New-ScheduledTaskTrigger -AtStartup');
    expect(script).toContain("$ErrorActionPreference = 'Stop'");
    // It never formats anything it didn't just make: there's no other disk named.
    expect(script.match(/Format-Volume/g)).toHaveLength(1);
    expect(script).toContain("throw 'There is already a virtual disk at that place'");
  });

  it('reads back what happened, and says so when nothing ran (the admin prompt declined)', () => {
    const d = tmp();
    const file = path.join(d, 'r.json');
    expect(readDriveResult(file)).toEqual({ ok: false, error: 'The Dev Drive wasn’t made: the administrator prompt was declined or closed' });
    writeFileSync(file, '\uFEFF{ "ok": true, "letter": "d" }');
    expect(readDriveResult(file)).toEqual({ ok: true, letter: 'D' });
    writeFileSync(file, '{ "ok": false, "error": "diskpart: no space" }');
    expect(readDriveResult(file)).toEqual({ ok: false, error: 'diskpart: no space' });
  });
});

describe('moving a project with a link left behind', () => {
  it('copies, checks, sets the original aside and leaves a link where it was', async () => {
    const { parent, dir } = project();
    const drive = tmp();
    const moved = await moveWithLink(dir, drive, mac, async () => undefined, 42);
    expect(moved).toEqual({ to: path.join(drive, 'game'), original: path.join(parent, 'game.beluga-moved-42') });
    expect(lstatSync(dir).isSymbolicLink()).toBe(true);
    expect(readlinkSync(dir)).toBe(path.join(drive, 'game'));
    // Through the old path, everything is where it was.
    expect(readFileSync(path.join(dir, 'Assets', 'Player.cs'), 'utf8')).toBe('class Player {}\n');
    expect(readFileSync(path.join(dir, 'Library', 'cache.bin'), 'utf8')).toBe('cache\n');
    expect(readlinkSync(path.join(dir, 'player-link'))).toBe('Assets/Player.cs');
    expect(existsSync(moved.original)).toBe(true);
  });

  it('changes nothing when the copy isn’t whole', async () => {
    const { dir } = project();
    const drive = tmp();
    const short: MoveSteps = { ...mac, copy: async (from, to) => (await mac.copy(from, to), rmSync(path.join(to, 'Library'), { recursive: true })) };
    await expect(moveWithLink(dir, drive, short)).rejects.toThrow(/The copy isn’t whole: Library\/cache.bin wasn’t copied/);
    expect(lstatSync(dir).isDirectory()).toBe(true);
    expect(existsSync(path.join(drive, 'game'))).toBe(false);
  });

  it('puts it all back when the last look fails, and when the link can’t be made', async () => {
    const { parent, dir } = project();
    const drive = tmp();
    await expect(moveWithLink(dir, drive, mac, async () => Promise.reject(new Error('git can’t read it')), 7)).rejects.toThrow('git can’t read it');
    expect(lstatSync(dir).isDirectory()).toBe(true);
    expect(readFileSync(path.join(dir, 'Assets', 'Player.cs'), 'utf8')).toBe('class Player {}\n');
    expect(existsSync(path.join(parent, 'game.beluga-moved-7'))).toBe(false);
    expect(existsSync(path.join(drive, 'game'))).toBe(false);

    const noLink: MoveSteps = { ...mac, link: () => { throw new Error('no junction'); } };
    await expect(moveWithLink(dir, drive, noLink, async () => undefined, 8)).rejects.toThrow('no junction');
    expect(lstatSync(dir).isDirectory()).toBe(true);
    expect(existsSync(path.join(drive, 'game'))).toBe(false);
  });

  it('won’t move over a folder of the same name, and sees a file changed in the copy', async () => {
    const { dir } = project();
    const drive = tmp();
    mkdirSync(path.join(drive, 'game'));
    await expect(moveWithLink(dir, drive, mac)).rejects.toThrow(/already a folder called game/);
    rmSync(path.join(drive, 'game'), { recursive: true });
    await mac.copy(dir, path.join(drive, 'game'));
    expect(await differs(dir, path.join(drive, 'game'))).toBeUndefined();
    writeFileSync(path.join(drive, 'game', 'Assets', 'Player.cs'), 'other size\n');
    utimesSync(path.join(drive, 'game', 'Assets', 'Player.cs'), new Date(0), new Date(0));
    expect(await differs(dir, path.join(drive, 'game'))).toBe('Assets/Player.cs isn’t the same size in the copy');
  });
});
