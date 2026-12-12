/**
 * ODAK-Outlook.ps1: reads the calendar of the classic Outlook that is already
 * open on this PC and writes the next days' meetings beside TAKIP.html as
 * ODAK-Outlook.js, which the page loads as a plain script. It only reads; it
 * never starts Outlook and never writes to it. The window helper starts it,
 * and it stops on its own once the helper (and so every ODAK window) is gone.
 */
import { OUTLOOK_FEED_FILE } from "../src/outlook-meetings.js";

export { OUTLOOK_FEED_FILE };
export const OUTLOOK_READER_FILE = "ODAK-Outlook.ps1";

export function outlookReaderSource() {
  return `$ErrorActionPreference='Stop'
$invariant=[Globalization.CultureInfo]::InvariantCulture

# One Outlook appointment as ODAK reads it, or nothing for what is not a
# meeting to show: all-day entries, cancelled ones and declined invitations.
function ConvertTo-OdakMeeting($item,[DateTime]$from,[DateTime]$until) {
  if ([int]$item.Class -ne 26) { return $null }
  if ($item.AllDayEvent) { return $null }
  $state=[int]$item.MeetingStatus
  if ($state -eq 5 -or $state -eq 7) { return $null }
  if ([int]$item.ResponseStatus -eq 4) { return $null }
  $start=[DateTime]$item.Start
  $end=[DateTime]$item.End
  if ($start -ge $until -or $end -le $from) { return $null }
  $title=([string]$item.Subject).Trim()
  if (!$title) { $title='(Konusuz)' }
  $key=''
  try { $key=[string]$item.GlobalAppointmentID } catch {}
  if (!$key) { try { $key=[string]$item.EntryID } catch {} }
  # A single meeting keeps its id when moved; one occurrence of a series is
  # told apart by its day.
  $recurring=$false
  try { $recurring=[bool]$item.IsRecurring } catch {}
  if ($recurring) { $key=$key+'|'+$start.ToString('yyyy-MM-dd',$invariant) }
  $place=''
  try { $place=([string]$item.Location).Trim() } catch {}
  # Private appointments show only that they are there.
  $private=$false
  try { $private=[int]$item.Sensitivity -ge 2 } catch {}
  if ($private) { $title='(Özel)'; $place='' }
  return [ordered]@{
    id=$key
    title=$title
    start=$start.ToString('yyyy-MM-ddTHH:mm',$invariant)
    end=$end.ToString('yyyy-MM-ddTHH:mm',$invariant)
    location=$place
  }
}

# Outlook objects are let go as soon as they are read: online Exchange limits
# how many a program may hold open.
function Release-OdakCom($value) {
  if ($null -ne $value -and [Runtime.InteropServices.Marshal]::IsComObject($value)) {
    try { [void][Runtime.InteropServices.Marshal]::ReleaseComObject($value) } catch {}
  }
}

# The calendar from the given day for the given days; recurring meetings come
# as their single occurrences.
function Read-OdakCalendar($app,[DateTime]$from,[int]$days) {
  $until=$from.AddDays($days)
  $space=$null; $folder=$null; $items=$null; $found=$null
  try {
    $space=$app.GetNamespace('MAPI')
    $folder=$space.GetDefaultFolder(9)
    $items=$folder.Items
    $items.IncludeRecurrences=$true
    $items.Sort('[Start]')
    $found=$items.Restrict("[Start] < '"+$until.ToString('g')+"' AND [End] > '"+$from.ToString('g')+"'")
    $list=New-Object System.Collections.ArrayList
    $item=$found.GetFirst()
    $guard=0
    while ($null -ne $item -and $guard -lt 1000) {
      $guard++
      try { $entry=ConvertTo-OdakMeeting $item $from $until; if ($entry) { [void]$list.Add($entry) } } catch {}
      Release-OdakCom $item
      $item=$found.GetNext()
    }
    Release-OdakCom $item
    return ,$list.ToArray()
  } finally {
    foreach ($value in @($found,$items,$folder,$space)) { Release-OdakCom $value }
  }
}

function Get-OdakOutlookFeed($app,[DateTime]$now) {
  $feed=[ordered]@{ readAt=$now.ToString('yyyy-MM-ddTHH:mm:ss',$invariant); state='closed'; items=@() }
  if ($null -eq $app) { return $feed }
  try {
    # A week back and six weeks on: enough for the calendar's month view.
    $feed.items=Read-OdakCalendar $app $now.Date.AddDays(-7) 49
    $feed.state='ok'
  } catch {
    $feed.state='error'
    $feed.message=[string]$_.Exception.Message
  }
  return $feed
}

function ConvertTo-OdakFeedScript($feed) {
  return 'window.ODAK_OUTLOOK='+(ConvertTo-Json $feed -Depth 4 -Compress)+';'
}

# Programs of this name running for this user (another user's on the same
# PC does not count).
function Get-OdakOwnProcess([string]$name) {
  $session=[Diagnostics.Process]::GetCurrentProcess().SessionId
  return @(Get-Process -Name $name -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session })
}

# Only a classic Outlook that is already open (OUTLOOK.EXE with its window) is
# read; none is started. Outlook runs once per user, so asking for it while it
# is open returns that same Outlook; the running-objects table alone misses
# it on some PCs. One without a window may be closing, and asking then would
# start it again, hidden.
function Get-OdakOutlookApp {
  $running=Get-OdakOwnProcess 'OUTLOOK'
  if (!$running.Count) { return $null }
  try { return [Runtime.InteropServices.Marshal]::GetActiveObject('Outlook.Application') } catch {}
  if (!@($running | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero }).Count) { return $null }
  return New-Object -ComObject 'Outlook.Application'
}

# The new Outlook (olk.exe) has no calendar to read from here.
function Test-OdakNewOutlook {
  return [bool](Get-OdakOwnProcess 'olk').Count
}

# One pass: what the page is told this minute, failures included.
function Read-OdakOutlook([DateTime]$now) {
  $app=$null
  try {
    $app=Get-OdakOutlookApp
    $feed=Get-OdakOutlookFeed $app $now
    if ($null -eq $app -and (Test-OdakNewOutlook)) { $feed.state='new' }
    return $feed
  } catch {
    return [ordered]@{ readAt=$now.ToString('yyyy-MM-ddTHH:mm:ss',$invariant); state='error'; items=@(); message=[string]$_.Exception.Message }
  } finally {
    Release-OdakCom $app
  }
}

function Write-OdakFeed([string]$target,[string]$text) {
  $temp=$target+'.tmp'
  [IO.File]::WriteAllText($temp,$text,(New-Object System.Text.UTF8Encoding $false))
  if (Test-Path -LiteralPath $target -PathType Leaf) { [IO.File]::Replace($temp,$target,[NullString]::Value) }
  else { [IO.File]::Move($temp,$target) }
}

function Test-OdakHelper([string]$prefix) {
  try { $ready=[Threading.EventWaitHandle]::OpenExisting($prefix+'.Ready') } catch { return $false }
  try { return $ready.WaitOne(0) } finally { $ready.Dispose() }
}

if ($MyInvocation.InvocationName -ne '.') {
  $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $prefix='Local\\ODAK.WindowSizing.'+$sid
  $target=Join-Path $PSScriptRoot '${OUTLOOK_FEED_FILE}'
  # Why the page hears nothing, when the file cannot be written at all.
  $failure=Join-Path ([IO.Path]::GetTempPath()) ('ODAK-Outlook.'+$sid+'.error.txt')
  # One reader per ODAK folder: two copies of ODAK each get their meetings.
  $hash=New-Object System.Security.Cryptography.SHA1Managed
  $folderKey=[BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($PSScriptRoot.ToLowerInvariant()))).Replace('-','').Substring(0,12)
  $single=New-Object System.Threading.Mutex($false,($prefix+'.Outlook.'+$folderKey))
  $owned=$false
  try { $owned=$single.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned=$true }
  if (!$owned) { $single.Dispose(); return }
  try {
    $running=$true
    while ($running) {
      $feed=Read-OdakOutlook ([DateTime]::Now)
      try { Write-OdakFeed $target (ConvertTo-OdakFeedScript $feed); [IO.File]::Delete($failure) }
      catch { try { [IO.File]::WriteAllText($failure,($target+[Environment]::NewLine+($_ | Out-String))) } catch {} }
      for ($i=0; $i -lt 12; $i++) {
        Start-Sleep -Seconds 5
        if (!(Test-OdakHelper $prefix)) { $running=$false; break }
      }
    }
  } catch {
    try { [IO.File]::WriteAllText($failure,($Error | Out-String)) } catch {}
    throw
  } finally {
    # The calendar is not left behind once ODAK is closed.
    try { [IO.File]::Delete($target) } catch {}
    $single.ReleaseMutex()
    $single.Dispose()
  }
}
`;
}
