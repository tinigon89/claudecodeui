import { spawn } from 'node:child_process';

const TRASH_TIMEOUT_MS = 120_000;

/**
 * Windows deletes for good, without a word, what its recycle bin cannot hold:
 * anything on a network or removable drive, on a drive whose bin is off, or
 * larger than the bin. So each item is checked against its drive's bin first.
 */
const TRASH_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName Microsoft.VisualBasic
$paths = [Console]::In.ReadToEnd() | ConvertFrom-Json
$results = foreach ($path in $paths) {
  $problem = $null
  try {
    $full = [IO.Path]::GetFullPath($path)
    $root = [IO.Path]::GetPathRoot($full)
    if ($full.TrimEnd('\\') -eq $root.TrimEnd('\\')) { throw 'This is a whole drive.' }
    $isFolder = [IO.Directory]::Exists($full)
    if (-not $isFolder -and -not [IO.File]::Exists($full)) { throw 'Not found.' }
    if ([IO.DriveInfo]::new($root).DriveType -ne 'Fixed') { throw 'This drive has no recycle bin.' }
    $volume = [regex]::Match((mountvol $root /L | Out-String), '\\{[0-9a-fA-F-]+\\}').Value
    $bin = Get-ItemProperty -LiteralPath "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\BitBucket\\Volume\\$volume" -ErrorAction SilentlyContinue
    if ($bin.NukeOnDelete -eq 1) { throw 'The recycle bin of this drive is turned off.' }
    $limit = if ($bin.MaxCapacity) { [double]$bin.MaxCapacity * 1MB } else { 1GB }
    $size = if ($isFolder) { (Get-ChildItem -LiteralPath $full -Recurse -Force -File | Measure-Object -Property Length -Sum).Sum } else { ([IO.FileInfo]::new($full)).Length }
    if ([double]$size -ge $limit) { throw 'Too large for the recycle bin.' }
    if ($isFolder) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($full, 'OnlyErrorDialogs', 'SendToRecycleBin') }
    else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($full, 'OnlyErrorDialogs', 'SendToRecycleBin') }
  } catch { $problem = $_.Exception.Message }
  [pscustomobject]@{ path = $path; error = $problem }
}
ConvertTo-Json -InputObject @($results) -Compress
`;

/** Used by the Assistant module for its `trash_files` tool, on Windows only. Paths go in over stdin, never as code. */
export function moveToRecycleBin(paths: string[]): Promise<Array<{ path: string; error: string | null }>> {
  return new Promise((resolve, reject) => {
    const encoded = Buffer.from(TRASH_SCRIPT, 'utf16le').toString('base64');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
      windowsHide: true,
      timeout: TRASH_TIMEOUT_MS,
    });
    let output = '';
    let problems = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { output += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { problems += chunk; });
    child.once('error', reject);
    child.once('close', () => {
      try {
        resolve(JSON.parse(output));
      } catch {
        reject(new Error(problems.trim().slice(0, 500) || 'The recycle bin did not answer.'));
      }
    });
    // A child that is already gone reports through `close`.
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(paths));
  });
}
