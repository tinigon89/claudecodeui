import { spawn } from 'node:child_process';

const TRASH_TIMEOUT_MS = 120_000;

/**
 * Windows deletes for good, without a word, what its recycle bin cannot hold:
 * anything on a network or removable drive, on a drive whose bin is off, or
 * larger than the bin. So each item is checked against its drive's bin first,
 * and one whose bin cannot be read is left alone. Each result is written as it
 * comes, so a script that is cut short still says what it did.
 */
const TRASH_SCRIPT = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName Microsoft.VisualBasic
$paths = [Console]::In.ReadToEnd() | ConvertFrom-Json
$policy = 'Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer'
$isOff = @("HKCU:\\$policy", "HKLM:\\$policy") | Where-Object { (Get-ItemProperty -LiteralPath $_ -ErrorAction SilentlyContinue).NoRecycleFiles -eq 1 }
foreach ($path in $paths) {
  $problem = $null
  try {
    if ($isOff) { throw 'The recycle bin is turned off on this computer.' }
    $full = [IO.Path]::GetFullPath($path)
    if ($full -cne $path) { throw 'Windows reads this path as another one.' }
    $root = [IO.Path]::GetPathRoot($full)
    if ($full.TrimEnd('\\') -eq $root.TrimEnd('\\')) { throw 'This is a whole drive.' }
    $isFolder = [IO.Directory]::Exists($full)
    if (-not $isFolder -and -not [IO.File]::Exists($full)) { throw 'Not found.' }
    for ($part = $full; $part -and $part -ne $root; $part = [IO.Path]::GetDirectoryName($part)) {
      if ((Get-Item -LiteralPath $part -Force).LinkType -in 'SymbolicLink', 'Junction') { throw 'It is, or is inside, a link to another place.' }
    }
    $drive = [IO.DriveInfo]::new($root)
    if ($drive.DriveType -ne 'Fixed') { throw 'This drive has no recycle bin.' }
    $volume = [regex]::Match((mountvol $root /L | Out-String), '\\{[0-9a-fA-F-]+\\}').Value
    if (-not $volume) { throw 'The recycle bin of this drive could not be checked.' }
    $bin = Get-ItemProperty -LiteralPath "HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\BitBucket\\Volume\\$volume" -ErrorAction SilentlyContinue
    if ($bin.NukeOnDelete -eq 1) { throw 'The recycle bin of this drive is turned off.' }
    $limit = if ($bin.MaxCapacity) { [double]$bin.MaxCapacity * 1MB } else { [Math]::Min(1GB, $drive.TotalSize * 0.03) }
    $size = if ($isFolder) { (Get-ChildItem -LiteralPath $full -Recurse -Force -File | Measure-Object -Property Length -Sum).Sum } else { ([IO.FileInfo]::new($full)).Length }
    if ([double]$size -ge $limit) { throw 'Too large for the recycle bin.' }
    if ($isFolder) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($full, 'OnlyErrorDialogs', 'SendToRecycleBin') }
    else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($full, 'OnlyErrorDialogs', 'SendToRecycleBin') }
  } catch { $problem = $_.Exception.Message }
  [Console]::Out.WriteLine((ConvertTo-Json -InputObject @{ path = $path; error = $problem } -Compress))
}
`;

type TrashResult = { path: string; error: string | null };

/** Used by the Assistant module for its `trash_files` tool, on Windows only. Paths go in over stdin, never as code. */
export function moveToRecycleBin(paths: string[]): Promise<TrashResult[]> {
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
      const done = new Map<string, string | null>();
      for (const line of output.split('\n')) {
        try {
          const result = JSON.parse(line) as TrashResult;
          done.set(result.path, result.error);
        } catch {
          // An empty or half-written line; its item is reported as unknown below.
        }
      }
      if (done.size === 0) {
        reject(new Error(problems.trim().slice(0, 500) || 'The recycle bin did not answer.'));
        return;
      }
      resolve(paths.map((entry) => ({
        path: entry,
        error: done.has(entry) ? done.get(entry)! : 'Unknown: stopped before this item was reported.',
      })));
    });
    // A child that is already gone reports through `close`.
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(paths));
  });
}
