/*
 * ODAK-Yedek.ps1: the daily backup without asking Chrome for a folder. A page
 * opened from a file (ODAK.cmd) gets no lasting folder permission, so ODAK
 * downloads the day's backup as "odak-gunluk-yedek-YYYY-MM-DD.zip" (records
 * and only the pictures the folder does not have yet), and this helper opens
 * it into the backup folder: kayit-yedegi-YYYY-MM-DD.json beside the others
 * (the newest 14 kept) and resimler/YYYY-MM/ for the pictures (never
 * removed). It tells the page where the folder is and which pictures it holds
 * through ODAK-Yedek.js next to TAKIP.html. The folder is the path in
 * ODAK-Yedek.txt there: the first time, the user picks it in Windows' folder
 * picker (closed without a choice: Documents\ODAK\Yedek);
 * ODAK's "Değiştir" downloads "odak-yedek-klasor-sec.txt", and the helper
 * opens the picker again.
 */

export const BACKUP_MOVER_FILE = "ODAK-Yedek.ps1";
export const BACKUP_STATUS_FILE = "ODAK-Yedek.js";
export const BACKUP_FOLDER_FILE = "ODAK-Yedek.txt";

export function backupMoverSource() {
  return `# ODAK: gunluk yedegi Indirilenler'den yedek klasorune tasir.
$ErrorActionPreference='Stop'
$invariant=[Globalization.CultureInfo]::InvariantCulture
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$OdakKeep=14
$OdakDaily='^kayit-yedegi-\\d{4}-\\d{2}-\\d{2}\\.json$'
$OdakDownload='^odak-gunluk-yedek-\\d{4}-\\d{2}-\\d{2}( \\(\\d+\\))?\\.zip$'
$OdakPicture='(img-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\\.(png|jpe?g|gif|webp|bmp)$'

$OdakFolderRequest='^odak-yedek-klasor-sec( \\(\\d+\\))?\\.txt$'

# Documents\\ODAK\\Yedek: where the folder picker starts, and the folder
# when it is closed without a choice.
function Get-OdakDefaultFolder {
  $documents=[Environment]::GetFolderPath('MyDocuments')
  if (!$documents) { $documents=Join-Path ([Environment]::GetFolderPath('UserProfile')) 'Documents' }
  return Join-Path (Join-Path $documents 'ODAK') 'Yedek'
}

# The folder is remembered in ODAK-Yedek.txt; where that file cannot be
# written (a read-only ODAK folder), for as long as the helper runs.
$script:OdakChosenFolder=''
# The user's own ODAK place (%LOCALAPPDATA%\\ODAK): the folder choice kept
# there too, so a new package folder (ODAK-Masaustu-1.x) does not ask again,
# and which package's helper is the one running now.
function Get-OdakUserDir {
  if (!$env:LOCALAPPDATA) { return '' }
  return Join-Path $env:LOCALAPPDATA 'ODAK'
}
function Set-OdakBackupFolder([string]$root,[string]$folder) {
  $script:OdakChosenFolder=$folder
  try { [void][IO.Directory]::CreateDirectory($folder) } catch {}
  $utf8=New-Object System.Text.UTF8Encoding $false
  try { [IO.File]::WriteAllText((Join-Path $root '${BACKUP_FOLDER_FILE}'),$folder,$utf8) } catch {}
  $user=Get-OdakUserDir
  if ($user) {
    try { [void][IO.Directory]::CreateDirectory($user); [IO.File]::WriteAllText((Join-Path $user '${BACKUP_FOLDER_FILE}'),$folder,$utf8) } catch {}
  }
}

# ODAK-Yedek.txt as UTF-8, or as Windows' own code page when Notepad saved
# it as ANSI (so ü, ş, ı in the path stay as they are).
function Read-OdakText([string]$path) {
  $bytes=[IO.File]::ReadAllBytes($path)
  try { return (New-Object System.Text.UTF8Encoding($false,$true)).GetString($bytes).TrimStart([char]0xFEFF) }
  catch { return [Text.Encoding]::Default.GetString($bytes) }
}

# Windows' own folder picker, in front of ODAK. Gives the chosen folder, or
# '' when it was closed.
function Show-OdakFolderPicker([string]$current) {
  Add-Type -AssemblyName System.Windows.Forms
  [Windows.Forms.Application]::EnableVisualStyles()
  $owner=New-Object Windows.Forms.Form
  $owner.TopMost=$true
  $owner.ShowInTaskbar=$false
  $owner.StartPosition='CenterScreen'
  $owner.Size=New-Object Drawing.Size 1,1
  $owner.Opacity=0
  $dialog=New-Object Windows.Forms.FolderBrowserDialog
  $dialog.Description='ODAK yedeklerinin yazılacağı klasörü seç.'
  $dialog.ShowNewFolderButton=$true
  if ($current -and (Test-Path -LiteralPath $current -PathType Container)) { $dialog.SelectedPath=$current }
  try {
    $owner.Show()
    $owner.Activate()
    if ($dialog.ShowDialog($owner) -eq [Windows.Forms.DialogResult]::OK) { return $dialog.SelectedPath }
    return ''
  } finally { $dialog.Dispose(); $owner.Dispose() }
}

# The backup folder: the path in ODAK-Yedek.txt. The first time there is
# none, the user picks it; closed without a choice, Documents\\ODAK\\Yedek.
# Kept in that file either way.
function Get-OdakBackupFolder([string]$root,[string]$fallback,[scriptblock]$pick) {
  $folder=''
  $user=Get-OdakUserDir
  foreach ($place in @($root,$user)) {
    if ($folder -or !$place) { continue }
    $config=Join-Path $place '${BACKUP_FOLDER_FILE}'
    if (Test-Path -LiteralPath $config -PathType Leaf) {
      # A path copied with Explorer's "Copy as path" keeps its quotes.
      $folder=(Read-OdakText $config).Trim().Trim([char]34).Trim()
      # Chosen in an earlier package folder: kept beside this one too.
      if ($folder -and $place -ne $root) { Set-OdakBackupFolder $root $folder }
    }
  }
  if (!$folder) { $folder=$script:OdakChosenFolder }
  if (!$folder) {
    if (!$fallback) { $fallback=Get-OdakDefaultFolder }
    if ($pick) { $folder=[string](& $pick $fallback) }
    if (!$folder) { $folder=$fallback }
    Set-OdakBackupFolder $root $folder
  }
  # One that cannot be made now (a drive not there) is said by the caller.
  try { [void][IO.Directory]::CreateDirectory($folder) } catch {}
  return $folder
}

# ODAK's "Değiştir" asks for another folder by downloading this small file.
function Get-OdakFolderRequests([string]$downloads) {
  if (!(Test-Path -LiteralPath $downloads -PathType Container)) { return ,@() }
  return ,@([IO.Directory]::GetFiles($downloads) | Where-Object { [IO.Path]::GetFileName($_) -match $OdakFolderRequest })
}

# The ids of the pictures already in the folder (empty files do not count:
# a write that never finished).
function Get-OdakFolderPictures([string]$folder) {
  $ids=New-Object 'Collections.Generic.List[string]'
  $pictures=Join-Path $folder 'resimler'
  if (!(Test-Path -LiteralPath $pictures -PathType Container)) { return ,$ids.ToArray() }
  foreach ($file in [IO.Directory]::EnumerateFiles($pictures,'*',[IO.SearchOption]::AllDirectories)) {
    $match=[regex]::Match([IO.Path]::GetFileName($file),$OdakPicture,'IgnoreCase')
    if ($match.Success -and (New-Object IO.FileInfo $file).Length -gt 0) { $ids.Add($match.Groups[1].Value.ToLowerInvariant()) }
  }
  return ,$ids.ToArray()
}

# Opens one downloaded backup into the folder. Only ODAK's own names are
# taken: the day's file at the top, pictures under resimler/YYYY-MM/.
function Import-OdakBackupZip([string]$zip,[string]$folder) {
  $result=[ordered]@{ daily=''; pictures=0; skipped=0 }
  $archive=[IO.Compression.ZipFile]::OpenRead($zip)
  try {
    foreach ($entry in $archive.Entries) {
      $name=$entry.FullName.Replace('\\','/')
      $picture=$false
      if ($name -match $OdakDaily) {
        $target=Join-Path $folder $name
        $result.daily=$name
        # An older download of the same day never replaces a newer one.
        if ((Test-Path -LiteralPath $target -PathType Leaf) -and (New-Object IO.FileInfo $target).LastWriteTime -gt $entry.LastWriteTime.DateTime) { continue }
      } elseif ($name -match '^resimler/(\\d{4}-\\d{2}|tarihsiz)/([^/]+)$' -and $Matches[2] -match $OdakPicture) {
        $picture=$true
        $month=$name.Split('/')[1]
        $directory=Join-Path (Join-Path $folder 'resimler') $month
        $target=Join-Path $directory $name.Split('/')[2]
        if ((Test-Path -LiteralPath $target -PathType Leaf) -and (New-Object IO.FileInfo $target).Length -gt 0) { continue }
      } else { continue }
      $temp=$target+'.tmp'
      try {
        if ($picture) { [void][IO.Directory]::CreateDirectory($directory) }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$temp,$true)
        if (Test-Path -LiteralPath $target -PathType Leaf) { [IO.File]::Delete($target) }
        [IO.File]::Move($temp,$target)
        if ($picture) { $result.pictures++ }
      } catch {
        try { [IO.File]::Delete($temp) } catch {}
        # A picture that cannot be written is sent again with the next
        # backup; the day's file itself must be written.
        if (!$picture) { throw }
        $result.skipped++
      }
    }
  } finally { $archive.Dispose() }
  # Only ODAK's own day files are ever removed, the oldest past fourteen.
  $days=@([IO.Directory]::GetFiles($folder) | ForEach-Object { [IO.Path]::GetFileName($_) } | Where-Object { $_ -match $OdakDaily } | Sort-Object -Descending)
  foreach ($old in @($days | Select-Object -Skip $OdakKeep)) { [IO.File]::Delete((Join-Path $folder $old)) }
  return $result
}

function ConvertTo-OdakBackupScript([string]$folder,$pictures,[string]$last,[DateTime]$now,[string]$message,[string]$lastAt='') {
  $status=[ordered]@{ readAt=$now.ToString('yyyy-MM-ddTHH:mm:ss',$invariant); folder=$folder; pictures=@($pictures); last=$last; lastAt=$lastAt; message=$message }
  return 'window.ODAK_BACKUP='+(ConvertTo-Json $status -Depth 3 -Compress)+';'
}

function Write-OdakBackupStatus([string]$target,[string]$text) {
  $temp=$target+'.tmp'
  [IO.File]::WriteAllText($temp,$text,(New-Object System.Text.UTF8Encoding $false))
  if (Test-Path -LiteralPath $target -PathType Leaf) { [IO.File]::Replace($temp,$target,[NullString]::Value) }
  else { [IO.File]::Move($temp,$target) }
}

# The newest day file in the folder, as "YYYY-MM-DD" (one dated after
# $today, from a wrong clock, is not taken for today's).
function Get-OdakLastBackup([string]$folder,[string]$today='9999-12-31') {
  $days=@([IO.Directory]::GetFiles($folder) | ForEach-Object { [IO.Path]::GetFileName($_) } | Where-Object { $_ -match $OdakDaily -and $_.Substring(13,10) -le $today } | Sort-Object -Descending)
  if (!$days.Count) { return '' }
  return $days[0].Substring(13,10)
}

# When that day file was last written ("Son yedek" in Ayarlar shows it).
function Get-OdakLastBackupTime([string]$folder,[string]$last) {
  if (!$last) { return '' }
  $file=Join-Path $folder ('kayit-yedegi-'+$last+'.json')
  if (!(Test-Path -LiteralPath $file -PathType Leaf)) { return '' }
  return (New-Object IO.FileInfo $file).LastWriteTime.ToString('yyyy-MM-ddTHH:mm:ss',$invariant)
}

# Every finished ODAK download, oldest first; one still being written (or
# just written) waits for the next pass.
function Get-OdakDownloads([string]$downloads,[DateTime]$now) {
  if (!(Test-Path -LiteralPath $downloads -PathType Container)) { return ,@() }
  return ,@([IO.Directory]::GetFiles($downloads) | Where-Object { [IO.Path]::GetFileName($_) -match $OdakDownload } | Where-Object { ($now - (New-Object IO.FileInfo $_).LastWriteTime).TotalSeconds -ge 2 } | Sort-Object { (New-Object IO.FileInfo $_).LastWriteTime })
}

function Get-OdakDownloadsFolder {
  try {
    $path=(New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path
    if ($path -and (Test-Path -LiteralPath $path -PathType Container)) { return $path }
  } catch {}
  return Join-Path $env:USERPROFILE 'Downloads'
}

# Moves each finished download into the folder. Returns whether anything
# happened and what to tell the page. A download that still fails after 15
# minutes (not just while OneDrive or a virus scan holds a file) is set aside
# as ".hatali". (The list is stored first: a foreach straight over the
# function would see the whole list as one item.)
function Invoke-OdakDownloads([string]$downloads,[string]$folder,[hashtable]$failed,[DateTime]$now) {
  $result=@{ changed=$false; problem='' }
  $zips=Get-OdakDownloads $downloads $now
  # A failure is what is said, even if another download then went well.
  $broken=$false
  foreach ($item in $zips) {
    $zip=[string]$item
    $result.changed=$true
    try {
      $done=Import-OdakBackupZip $zip $folder
      $failed.Remove($zip)
      # Taken: a zip that cannot be deleted yet is only taken again.
      try { [IO.File]::Delete($zip) } catch {}
      if (!$broken) { $result.problem=$(if ($done.skipped) { [string]$done.skipped+' resim yazılamadı; sonraki yedekte yeniden denenecek.' } else { '' }) }
    } catch {
      $broken=$true
      if (!$failed.ContainsKey($zip)) { $failed[$zip]=$now }
      $result.problem=[IO.Path]::GetFileName($zip)+' açılamadı: '+[string]$_.Exception.Message
      if (($now - [DateTime]$failed[$zip]).TotalMinutes -ge 15) {
        try { [IO.File]::Move($zip,$zip+'.hatali'); $failed.Remove($zip) } catch {}
      }
    }
  }
  return $result
}

function Test-OdakHelper([string]$prefix) {
  try { $ready=[Threading.EventWaitHandle]::OpenExisting($prefix+'.Ready') } catch { return $false }
  try { return $ready.WaitOne(0) } finally { $ready.Dispose() }
}

# Whether an ODAK window is open: the main window ("Genel bakış · Odak"…)
# or the widget ("ODAK · Özet"…). The helper lives as long as one is, so it
# does not depend on the window helper having started in time.
function Test-OdakWindowOpen {
  if (-not ('OdakBackupWindows' -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class OdakBackupWindows {
  delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr p);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  public static bool AnyOpen() {
    bool found = false;
    EnumWindows(delegate (IntPtr h, IntPtr p) {
      if (!IsWindowVisible(h)) return true;
      var t = new StringBuilder(512);
      GetWindowText(h, t, t.Capacity);
      string title = t.ToString();
      if (title.EndsWith(" \u00b7 Odak") || title.StartsWith("ODAK \u00b7 \u00d6zet")) { found = true; return false; }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@
  }
  return [OdakBackupWindows]::AnyOpen()
}

if ($MyInvocation.InvocationName -ne '.') {
  $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $prefix='Local\\ODAK.WindowSizing.'+$sid
  $target=Join-Path $PSScriptRoot '${BACKUP_STATUS_FILE}'
  $failure=Join-Path ([IO.Path]::GetTempPath()) ('ODAK-Yedek.'+$sid+'.error.txt')
  $hash=New-Object System.Security.Cryptography.SHA1Managed
  $folderKey=[BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($PSScriptRoot.ToLowerInvariant()))).Replace('-','').Substring(0,12)
  $single=New-Object System.Threading.Mutex($false,($prefix+'.Yedek.'+$folderKey))
  $owned=$false
  try { $owned=$single.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned=$true }
  if (!$owned) { $single.Dispose(); return }
  # The newest started helper is the one: one left from an older package
  # folder stops instead of taking the same downloads into its own folder.
  $active=''
  $user=Get-OdakUserDir
  if ($user) {
    $active=Join-Path $user 'ODAK-Yedek.aktif.txt'
    try { [void][IO.Directory]::CreateDirectory($user); [IO.File]::WriteAllText($active,$PSScriptRoot,(New-Object System.Text.UTF8Encoding $false)) } catch { $active='' }
  }
  try {
    $downloads=Get-OdakDownloadsFolder
    $running=$true
    $pass=0
    # What went wrong last, said until a backup succeeds; and since when each
    # download has been failing (after 15 minutes it is set aside).
    $problem=''
    $failed=@{}
    $gone=0
    while ($running) {
      $changed=$false
      if ($active) {
        $newest=''
        try { $newest=(Read-OdakText $active).Trim() } catch {}
        if ($newest -and $newest -ne $PSScriptRoot) { break }
      }
      try {
        $folder=Get-OdakBackupFolder $PSScriptRoot '' { param($start) Show-OdakFolderPicker $start }
        # "Değiştir" works even while the folder cannot be reached.
        $requests=Get-OdakFolderRequests $downloads
        if ($requests.Count) {
          foreach ($request in $requests) { try { [IO.File]::Delete($request) } catch {} }
          $chosen=Show-OdakFolderPicker $folder
          if ($chosen -and $chosen -ne $folder) { Set-OdakBackupFolder $PSScriptRoot $chosen; $folder=$chosen; $problem='' }
          $changed=$true
        }
        $reachable=Test-Path -LiteralPath $folder -PathType Container
        if (!$reachable) {
          $text='Yedek klasörüne ulaşılamıyor: '+$folder
          if ($problem -ne $text) { $problem=$text; $changed=$true }
        } else {
          if ($problem -like 'Yedek klasörüne ulaşılamıyor:*') { $problem=''; $changed=$true }
          $moved=Invoke-OdakDownloads $downloads $folder $failed ([DateTime]::Now)
          if ($moved.changed) { $problem=$moved.problem; $changed=$true }
        }
        # Told at once after a change, else once a minute (so the page can
        # tell a running helper from a file left behind).
        if ($changed -or $pass % 12 -eq 0) {
          $pictures=$(if ($reachable) { Get-OdakFolderPictures $folder } else { @() })
          $last=$(if ($reachable) { Get-OdakLastBackup $folder ([DateTime]::Now.ToString('yyyy-MM-dd',$invariant)) } else { '' })
          $lastAt=$(if ($reachable) { Get-OdakLastBackupTime $folder $last } else { '' })
          Write-OdakBackupStatus $target (ConvertTo-OdakBackupScript $folder $pictures $last ([DateTime]::Now) $problem $lastAt)
        }
        [IO.File]::Delete($failure)
      } catch {
        try { [IO.File]::WriteAllText($failure,($_ | Out-String)) } catch {}
      }
      $pass++
      Start-Sleep -Seconds 5
      # The first minute ODAK's window may still be opening; after that the
      # helper stops once neither the window helper nor an ODAK window is
      # there (asked twice, so a window being redrawn is not taken for none).
      if ($pass -ge 12 -and !(Test-OdakHelper $prefix)) {
        $open=$true
        try { $open=Test-OdakWindowOpen } catch { $open=$true }
        if (!$open) { $gone++ } else { $gone=0 }
        if ($gone -ge 2) { $running=$false }
      }
    }
  } finally {
    try { [IO.File]::Delete($target) } catch {}
    $single.ReleaseMutex()
    $single.Dispose()
  }
}
`;
}
