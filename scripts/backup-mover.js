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
 * picker (closed without a choice: "ODAK Yedek" in OneDrive or Documents);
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

# "ODAK Yedek" in OneDrive (work or personal), else in Documents: where the
# folder picker starts, and the folder when it is closed without a choice.
function Get-OdakDefaultFolder {
  $base=$env:OneDriveCommercial
  if (!$base) { $base=$env:OneDrive }
  if (!$base) { $base=[Environment]::GetFolderPath('MyDocuments') }
  return Join-Path $base 'ODAK Yedek'
}

function Set-OdakBackupFolder([string]$root,[string]$folder) {
  [void][IO.Directory]::CreateDirectory($folder)
  [IO.File]::WriteAllText((Join-Path $root '${BACKUP_FOLDER_FILE}'),$folder,(New-Object System.Text.UTF8Encoding $false))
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
  $dialog.Description='ODAK yedeklerinin yazılacağı klasörü seç (ör. OneDrive içinde bir klasör).'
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
# none, the user picks it; closed without a choice, "ODAK Yedek" in
# OneDrive or Documents. Kept in that file either way.
function Get-OdakBackupFolder([string]$root,[string]$fallback,[scriptblock]$pick) {
  $config=Join-Path $root '${BACKUP_FOLDER_FILE}'
  $folder=''
  if (Test-Path -LiteralPath $config -PathType Leaf) {
    $folder=([IO.File]::ReadAllText($config)).Trim()
  }
  if (!$folder) {
    if (!$fallback) { $fallback=Get-OdakDefaultFolder }
    if ($pick) { $folder=[string](& $pick $fallback) }
    if (!$folder) { $folder=$fallback }
    Set-OdakBackupFolder $root $folder
  }
  [void][IO.Directory]::CreateDirectory($folder)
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
  $result=[ordered]@{ daily=''; pictures=0 }
  $archive=[IO.Compression.ZipFile]::OpenRead($zip)
  try {
    foreach ($entry in $archive.Entries) {
      $name=$entry.FullName.Replace('\\','/')
      if ($name -match $OdakDaily) {
        $target=Join-Path $folder $name
        $result.daily=$name
      } elseif ($name -match '^resimler/(\\d{4}-\\d{2}|tarihsiz)/([^/]+)$' -and $Matches[2] -match $OdakPicture) {
        $month=$name.Split('/')[1]
        $directory=Join-Path (Join-Path $folder 'resimler') $month
        [void][IO.Directory]::CreateDirectory($directory)
        $target=Join-Path $directory $name.Split('/')[2]
        if ((Test-Path -LiteralPath $target -PathType Leaf) -and (New-Object IO.FileInfo $target).Length -gt 0) { continue }
        $result.pictures++
      } else { continue }
      $temp=$target+'.tmp'
      [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$temp,$true)
      if (Test-Path -LiteralPath $target -PathType Leaf) { [IO.File]::Delete($target) }
      [IO.File]::Move($temp,$target)
    }
  } finally { $archive.Dispose() }
  # Only ODAK's own day files are ever removed, the oldest past fourteen.
  $days=@([IO.Directory]::GetFiles($folder) | ForEach-Object { [IO.Path]::GetFileName($_) } | Where-Object { $_ -match $OdakDaily } | Sort-Object -Descending)
  foreach ($old in @($days | Select-Object -Skip $OdakKeep)) { [IO.File]::Delete((Join-Path $folder $old)) }
  return $result
}

function ConvertTo-OdakBackupScript([string]$folder,$pictures,[string]$last,[DateTime]$now,[string]$message) {
  $status=[ordered]@{ readAt=$now.ToString('yyyy-MM-ddTHH:mm:ss',$invariant); folder=$folder; pictures=@($pictures); last=$last; message=$message }
  return 'window.ODAK_BACKUP='+(ConvertTo-Json $status -Depth 3 -Compress)+';'
}

function Write-OdakBackupStatus([string]$target,[string]$text) {
  $temp=$target+'.tmp'
  [IO.File]::WriteAllText($temp,$text,(New-Object System.Text.UTF8Encoding $false))
  if (Test-Path -LiteralPath $target -PathType Leaf) { [IO.File]::Replace($temp,$target,[NullString]::Value) }
  else { [IO.File]::Move($temp,$target) }
}

# The newest day file in the folder, as "YYYY-MM-DD".
function Get-OdakLastBackup([string]$folder) {
  $days=@([IO.Directory]::GetFiles($folder) | ForEach-Object { [IO.Path]::GetFileName($_) } | Where-Object { $_ -match $OdakDaily } | Sort-Object -Descending)
  if (!$days.Count) { return '' }
  return $days[0].Substring(13,10)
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

function Test-OdakHelper([string]$prefix) {
  try { $ready=[Threading.EventWaitHandle]::OpenExisting($prefix+'.Ready') } catch { return $false }
  try { return $ready.WaitOne(0) } finally { $ready.Dispose() }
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
  try {
    $downloads=Get-OdakDownloadsFolder
    $running=$true
    $pass=0
    while ($running) {
      $message=''
      $changed=$false
      try {
        $folder=Get-OdakBackupFolder $PSScriptRoot '' { param($start) Show-OdakFolderPicker $start }
        $requests=Get-OdakFolderRequests $downloads
        if ($requests.Count) {
          foreach ($request in $requests) { try { [IO.File]::Delete($request) } catch {} }
          $chosen=Show-OdakFolderPicker $folder
          if ($chosen -and $chosen -ne $folder) { Set-OdakBackupFolder $PSScriptRoot $chosen; $folder=$chosen }
          $changed=$true
        }
        foreach ($zip in Get-OdakDownloads $downloads ([DateTime]::Now)) {
          try { [void](Import-OdakBackupZip $zip $folder); [IO.File]::Delete($zip); $changed=$true }
          catch { $message=[string]$_.Exception.Message }
        }
        # Told at once after a backup, else once a minute (so the page can
        # tell a running helper from a file left behind).
        if ($changed -or $message -or $pass % 12 -eq 0) {
          Write-OdakBackupStatus $target (ConvertTo-OdakBackupScript $folder (Get-OdakFolderPictures $folder) (Get-OdakLastBackup $folder) ([DateTime]::Now) $message)
        }
        [IO.File]::Delete($failure)
      } catch {
        try { [IO.File]::WriteAllText($failure,($_ | Out-String)) } catch {}
      }
      $pass++
      Start-Sleep -Seconds 5
      if (!(Test-OdakHelper $prefix)) { $running=$false }
    }
  } finally {
    try { [IO.File]::Delete($target) } catch {}
    $single.ReleaseMutex()
    $single.Dispose()
  }
}
`;
}
