import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Make a Dev Drive for Beluga's worktrees (BLG-1069): a dynamic VHDX on a disk you already have,
 * formatted as a Dev Drive (ReFS, which block-clones), mounted again at each startup. One script
 * run elevated: one Windows admin prompt. diskpart makes the virtual disk (every edition has it;
 * New-VHD needs Hyper-V, which Windows 11 Home hasn't), Format-Volume -DevDrive formats it.
 *
 * Off until it has been tried on Windows: only with BELUGA_DEV_DRIVE_SETUP=1 (devDriveSetupOn).
 */

/** Whether Beluga may make a Dev Drive and move a project onto it here (Windows, and switched on for testing). */
export function devDriveSetupOn(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' && env.BELUGA_DEV_DRIVE_SETUP === '1';
}

/** Single quotes for PowerShell: '' inside. */
const ps = (s: string): string => `'${s.replace(/'/g, "''")}'`;

export interface DriveScript {
  /** Where the virtual disk file goes ("C:\\Beluga\\DevDrive.vhdx"). */
  readonly vhdx: string;
  /** Its largest size, in GB (dynamic: it only takes what's written). At least 50 (Windows' minimum). */
  readonly maxGB: number;
  /** The volume's name ("Beluga Dev Drive"). */
  readonly label: string;
  /** Where the script writes what happened, as JSON ({ ok, letter } or { ok: false, error }). */
  readonly result: string;
}

export const MIN_GB = 50;

/**
 * The PowerShell that makes it. Pure (the text): every step stops the script on error, and what
 * happened goes to `result` either way, since an elevated window's output can't be read back.
 */
export function devDriveScript(o: DriveScript): string {
  const size = Math.max(MIN_GB, Math.ceil(o.maxGB)) * 1024;
  const diskpart = [`create vdisk file="${o.vhdx}" maximum=${size} type=expandable`, `select vdisk file="${o.vhdx}"`, 'attach vdisk', 'convert gpt', 'create partition primary', 'assign'].join('\r\n');
  return [
    "$ErrorActionPreference = 'Stop'",
    `$result = ${ps(o.result)}`,
    'try {',
    `  if (Test-Path ${ps(o.vhdx)}) { throw 'There is already a virtual disk at that place' }`,
    `  New-Item -ItemType Directory -Force -Path ${ps(path.win32.dirname(o.vhdx))} | Out-Null`,
    '  $dp = Join-Path $env:TEMP ("beluga-devdrive-" + [guid]::NewGuid() + ".txt")',
    `  Set-Content -Path $dp -Encoding ASCII -Value ${ps(diskpart)}`,
    '  $out = & diskpart /s $dp',
    '  Remove-Item $dp -Force',
    "  if ($LASTEXITCODE -ne 0) { throw ('diskpart: ' + ($out -join ' ')) }",
    `  $disk = Get-DiskImage -ImagePath ${ps(o.vhdx)} | Get-Disk`,
    '  $part = Get-Partition -DiskNumber $disk.Number | Where-Object { $_.DriveLetter } | Select-Object -First 1',
    "  if (-not $part) { throw 'The new drive got no letter' }",
    `  Format-Volume -DriveLetter $part.DriveLetter -DevDrive -NewFileSystemLabel ${ps(o.label)} -Confirm:$false | Out-Null`,
    // Mounted again at each startup, before anyone signs in (Windows doesn't do it for a VHDX made this way).
    `  $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ${ps(`-NoProfile -WindowStyle Hidden -Command "Mount-DiskImage -ImagePath '${o.vhdx.replace(/'/g, "''")}' -ErrorAction SilentlyContinue"`)}`,
    '  $trigger = New-ScheduledTaskTrigger -AtStartup',
    "  $who = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest",
    `  Register-ScheduledTask -TaskName ${ps(`Beluga Dev Drive (${path.win32.basename(o.vhdx)})`)} -Action $action -Trigger $trigger -Principal $who -Force | Out-Null`,
    '  @{ ok = $true; letter = [string]$part.DriveLetter } | ConvertTo-Json | Set-Content -Path $result -Encoding UTF8',
    '} catch {',
    '  @{ ok = $false; error = $_.Exception.Message } | ConvertTo-Json | Set-Content -Path $result -Encoding UTF8',
    '}',
  ].join('\r\n');
}

export type DriveResult = { readonly ok: true; readonly letter: string } | { readonly ok: false; readonly error: string };

/** Read what the script said (a missing or unreadable file: it never ran, or the admin prompt was declined). */
export function readDriveResult(file: string): DriveResult {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as { ok?: boolean; letter?: string; error?: string };
    if (raw.ok && typeof raw.letter === 'string' && /^[A-Za-z]$/.test(raw.letter)) return { ok: true, letter: raw.letter.toUpperCase() };
    return { ok: false, error: raw.error || 'The Dev Drive wasn’t made' };
  } catch {
    return { ok: false, error: 'The Dev Drive wasn’t made: the administrator prompt was declined or closed' };
  }
}

const LONG = 15 * 60_000;

/**
 * Make a Dev Drive: the script above, run elevated (Windows asks for an administrator once) and
 * waited for. → its drive letter, or why it wasn't made.
 */
export async function makeDevDrive(o: Omit<DriveScript, 'result'>): Promise<DriveResult> {
  const tag = randomUUID();
  const script = path.join(os.tmpdir(), `beluga-devdrive-${tag}.ps1`);
  const result = path.join(os.tmpdir(), `beluga-devdrive-${tag}.json`);
  writeFileSync(script, `\uFEFF${devDriveScript({ ...o, result })}`, 'utf8');
  try {
    const inner = `-NoProfile -ExecutionPolicy Bypass -File "${script}"`;
    await new Promise<void>((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-Command', `Start-Process powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList ${ps(inner)}`], { timeout: LONG, windowsHide: true }, () => resolve());
    });
    return readDriveResult(result);
  } finally {
    rmSync(script, { force: true });
    if (existsSync(result)) rmSync(result, { force: true });
  }
}

/** The Windows build and its update revision ("10.0.22631" and UBR 4602), to know Dev Drives are there (22621.2338+). */
export async function windowsHasDevDrive(release = os.release()): Promise<boolean> {
  const build = Number(release.split('.')[2]);
  if (!(build >= 22621)) return false;
  if (build > 22621) return true;
  const ubr = await new Promise<number>((resolve) => {
    execFile('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion', '/v', 'UBR'], { timeout: 10_000, windowsHide: true }, (_err, out) => resolve(parseInt(/UBR\s+REG_DWORD\s+0x([0-9a-f]+)/i.exec(String(out ?? ''))?.[1] ?? '0', 16)));
  });
  return ubr >= 2338;
}
